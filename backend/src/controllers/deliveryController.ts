import type { RequestHandler } from "express";
import type { PoolClient } from "pg";
import pool from "../config/db";
import { deliveryStatusToRemitoStatus } from "../services/deliveryStatuses";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const timestampWithTimezonePattern = /(?:Z|[+-]\d{2}:\d{2})$/i;
const maximumBatchSize = 100;
const maximumTextLength = 100_000;
const deliveryStatuses = new Set([
  "entregado_conforme",
  "entrega_parcial",
  "rechazado_total",
]);
interface DeliveryEventInput {
  tenant_id: string;
  route_id: string;
  remito_id: string;
  driver_user_id?: string;
  status: string;
  failure_reason?: string | null;
  reason_code?: string | null;
  custom_reason?: string | null;
  notes?: string | null;
  signature_url?: string | null;
  photo_evidence_url?: string | null;
  latitude?: number | string | null;
  longitude?: number | string | null;
  event_timestamp_utc: string;
}

function isOptionalText(value: unknown, maximumLength = maximumTextLength): boolean {
  return value === undefined || value === null ||
    (typeof value === "string" && value.length <= maximumLength);
}

function parseCoordinate(value: unknown, minimum: number, maximum: number): number | null | undefined {
  if (value === undefined || value === null || value === "") {
    return null;
  }
  if (typeof value !== "number" && typeof value !== "string") {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= minimum && parsed <= maximum
    ? parsed
    : undefined;
}

function isValidEvent(value: unknown, tenantId: string, driverUserId: string): value is DeliveryEventInput {
  if (!value || typeof value !== "object") {
    return false;
  }

  const event = value as Record<string, unknown>;
  const latitude = parseCoordinate(event.latitude, -90, 90);
  const longitude = parseCoordinate(event.longitude, -180, 180);
  const timestamp =
    typeof event.event_timestamp_utc === "string"
      ? Date.parse(event.event_timestamp_utc)
      : Number.NaN;

  return (
    event.tenant_id === tenantId &&
    typeof event.route_id === "string" &&
    uuidPattern.test(event.route_id) &&
    typeof event.remito_id === "string" &&
    uuidPattern.test(event.remito_id) &&
    (event.driver_user_id === undefined || event.driver_user_id === driverUserId) &&
    typeof event.status === "string" &&
    deliveryStatuses.has(event.status) &&
    isOptionalText(event.failure_reason, 100) &&
    isOptionalText(event.reason_code, 150) &&
    isOptionalText(event.custom_reason) &&
    isOptionalText(event.notes) &&
    isOptionalText(event.signature_url) &&
    isOptionalText(event.photo_evidence_url) &&
    latitude !== undefined &&
    longitude !== undefined &&
    typeof event.event_timestamp_utc === "string" &&
    timestampWithTimezonePattern.test(event.event_timestamp_utc) &&
    Number.isFinite(timestamp)
  );
}

export const processDeliveryEvent: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  if (!authenticatedUser?.userId) {
    res.status(401).json({
      error: "El token del chofer debe incluir su UUID en el claim sub o user_id.",
    });
    return;
  }

  const tenantId = authenticatedUser.tenantId;
  const body = req.body as Record<string, unknown> | undefined;
  const rawEvents = Array.isArray(body?.events) ? body.events : [body];

  if (
    rawEvents.length === 0 ||
    rawEvents.length > maximumBatchSize ||
    !rawEvents.every((event) => isValidEvent(event, tenantId, authenticatedUser.userId!))
  ) {
    res.status(400).json({
      error: `Evento inválido. Se requiere tenant y UUID de ruta/remito válidos, status permitido, fecha con zona horaria y un lote de 1 a ${maximumBatchSize} eventos.`,
    });
    return;
  }

  const events = rawEvents as DeliveryEventInput[];
  let client: PoolClient | undefined;
  let transactionStarted = false;

  try {
    client = await pool.connect();
    await client.query("BEGIN");
    transactionStarted = true;

    const results: Array<{ event_id: string; remito_id: string; remito_status: string }> = [];
    for (const event of events) {
      const route = await client.query<{ driver_id: string | null }>(
        `SELECT driver_id
         FROM routes
         WHERE id = $1 AND tenant_id = $2
         FOR UPDATE`,
        [event.route_id, tenantId],
      );
      if (route.rowCount !== 1) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        res.status(404).json({ error: `Hoja de ruta no encontrada: ${event.route_id}.` });
        return;
      }

      if (route.rows[0].driver_id !== authenticatedUser.userId) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        res.status(403).json({
          error: "El chofer autenticado no está asignado a una de las rutas del evento.",
        });
        return;
      }

      const remito = await client.query<{ id: string }>(
        `SELECT id
         FROM remitos
         WHERE id = $1 AND tenant_id = $2 AND route_id = $3
         FOR UPDATE`,
        [event.remito_id, tenantId, event.route_id],
      );
      if (remito.rowCount !== 1) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        res.status(404).json({
          error: `El remito ${event.remito_id} no pertenece a la ruta indicada.`,
        });
        return;
      }

      const latitude = parseCoordinate(event.latitude, -90, 90) ?? null;
      const longitude = parseCoordinate(event.longitude, -180, 180) ?? null;
      const insertedEvent = await client.query<{ id: string }>(
        `INSERT INTO delivery_events
          (tenant_id, route_id, remito_id, driver_user_id, recorded_by_user_id, status, failure_reason,
           reason_code, custom_reason, notes, signature_url, photo_evidence_url,
           latitude, longitude, event_timestamp_utc)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
         RETURNING id`,
        [
          tenantId,
          event.route_id,
          event.remito_id,
          authenticatedUser.userId,
          authenticatedUser.userId,
          event.status,
          event.failure_reason || null,
          event.reason_code || null,
          event.custom_reason || null,
          event.notes || null,
          event.signature_url || null,
          event.photo_evidence_url || null,
          latitude,
          longitude,
          event.event_timestamp_utc,
        ],
      );

      const updatedRemito = await client.query<{ status: string }>(
        `UPDATE remitos r
         SET status = $1,
             route_id = CASE WHEN $7 THEN NULL ELSE r.route_id END,
             stop_order = CASE WHEN $7 THEN NULL ELSE r.stop_order END
         WHERE r.id = $2
           AND r.tenant_id = $3
           AND r.route_id = $4
           AND NOT EXISTS (
             SELECT 1
             FROM delivery_events newer
             WHERE newer.remito_id = r.id
               AND newer.tenant_id = r.tenant_id
               AND (newer.event_timestamp_utc, newer.id) >
                   ($5::timestamptz, $6::uuid)
           )
         RETURNING r.status`,
        [
          deliveryStatusToRemitoStatus[event.status],
          event.remito_id,
          tenantId,
          event.route_id,
          event.event_timestamp_utc,
          insertedEvent.rows[0].id,
          event.status === "rechazado_total",
        ],
      );
      const currentRemitoStatus =
        updatedRemito.rows[0]?.status ??
        (
          await client.query<{ status: string }>(
            "SELECT status FROM remitos WHERE id = $1 AND tenant_id = $2",
            [event.remito_id, tenantId],
          )
        ).rows[0]?.status;
      if (!currentRemitoStatus) {
        throw new Error("No se pudo determinar el estado actual del remito.");
      }

      results.push({
        event_id: insertedEvent.rows[0].id,
        remito_id: event.remito_id,
        remito_status: currentRemitoStatus,
      });
    }

    for (const routeId of new Set(events.map((event) => event.route_id))) {
      const routeProgress = await client.query<{
        has_delivery: boolean;
        has_pending_remitos: boolean;
      }>(
        `SELECT
           EXISTS (
             SELECT 1 FROM delivery_events
             WHERE tenant_id = $1 AND route_id = $2
           ) AS has_delivery,
           EXISTS (
             SELECT 1 FROM remitos
             WHERE tenant_id = $1 AND route_id = $2
               AND status NOT IN ('entregado', 'parcial', 'rechazado')
           ) AS has_pending_remitos`,
        [tenantId, routeId],
      );
      if (
        routeProgress.rows[0].has_delivery &&
        !routeProgress.rows[0].has_pending_remitos
      ) {
        const completedRoute = await client.query<{ id: string }>(
          `UPDATE routes
           SET status = 'completada'
           WHERE id = $1 AND tenant_id = $2 AND status = 'en_curso'
           RETURNING id`,
          [routeId, tenantId],
        );
        if (completedRoute.rowCount === 1) {
          await client.query(
            `INSERT INTO route_status_events
              (tenant_id, route_id, from_status, to_status, changed_by, reason)
             VALUES ($1, $2, 'en_curso', 'completada', $3,
                     'Todos los remitos recibieron un resultado de entrega.')`,
            [tenantId, routeId, authenticatedUser.userId],
          );
        }
      }
    }

    await client.query("COMMIT");
    transactionStarted = false;
    res.status(200).json({
      success: true,
      message: "Rendición de entrega sincronizada correctamente.",
      eventos_procesados: results.length,
      eventos: results,
    });
  } catch (error) {
    if (transactionStarted && client) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        next(rollbackError);
        return;
      }
    }
    next(error);
  } finally {
    client?.release();
  }
};
