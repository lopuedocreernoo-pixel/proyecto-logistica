import { createHash } from "node:crypto";
import type { RequestHandler } from "express";
import type { PoolClient } from "pg";
import pool from "../config/db";
import {
  processCustomerNotificationOutbox,
  queueNextStopCustomerAlert,
} from "../services/customerNotifications";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const publicTokenPattern = /^[A-Za-z0-9_-]{40,60}$/;

function isValidCoordinate(latitude: unknown, longitude: unknown): boolean {
  return typeof latitude === "number" &&
    Number.isFinite(latitude) &&
    latitude >= -90 &&
    latitude <= 90 &&
    typeof longitude === "number" &&
    Number.isFinite(longitude) &&
    longitude >= -180 &&
    longitude <= 180;
}

function getPositiveNumber(name: string, fallback: number): number {
  const rawValue = process.env[name];
  if (rawValue === undefined) return fallback;
  const value = Number(rawValue);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} debe ser un número mayor que cero.`);
  }
  return value;
}

function isValidDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value;
}

export const setRouteTrackingConsent: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const routeId = req.params.routeId;
  const accepted = req.body?.accepted;
  if (
    !authenticatedUser?.userId ||
    typeof routeId !== "string" ||
    !uuidPattern.test(routeId) ||
    typeof accepted !== "boolean"
  ) {
    res.status(400).json({ error: "Se requiere una ruta válida y aceptar o revocar el seguimiento." });
    return;
  }

  try {
    const route = await pool.query(
      `SELECT 1 FROM routes
       WHERE id = $1 AND tenant_id = $2 AND driver_id = $3
         AND ($4::boolean = FALSE OR status = 'en_curso')`,
      [routeId, authenticatedUser.tenantId, authenticatedUser.userId, accepted],
    );
    if (route.rowCount !== 1) {
      res.status(404).json({ error: "La ruta activa no está asignada a este chofer." });
      return;
    }

    if (accepted) {
      await pool.query(
        `INSERT INTO driver_route_tracking_consents
           (route_id, tenant_id, driver_user_id, accepted_at, revoked_at)
         VALUES ($1, $2, $3, CURRENT_TIMESTAMP, NULL)
         ON CONFLICT (route_id, driver_user_id) DO UPDATE
         SET accepted_at = CURRENT_TIMESTAMP, revoked_at = NULL`,
        [routeId, authenticatedUser.tenantId, authenticatedUser.userId],
      );
    } else {
      await pool.query(
        `UPDATE driver_route_tracking_consents
         SET revoked_at = CURRENT_TIMESTAMP
         WHERE route_id = $1 AND tenant_id = $2
           AND driver_user_id = $3 AND revoked_at IS NULL`,
        [routeId, authenticatedUser.tenantId, authenticatedUser.userId],
      );
    }
    res.status(200).json({
      success: true,
      tracking_enabled: accepted,
      message: accepted
        ? "Seguimiento de ubicación activado para esta ruta."
        : "Seguimiento de ubicación desactivado.",
    });
  } catch (error) {
    next(error);
  }
};

export const getRouteTrackingConsent: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const routeId = req.params.routeId;
  if (
    !authenticatedUser?.userId ||
    typeof routeId !== "string" ||
    !uuidPattern.test(routeId)
  ) {
    res.status(400).json({ error: "Se requiere una ruta válida." });
    return;
  }
  try {
    const result = await pool.query<{ tracking_enabled: boolean }>(
      `SELECT COALESCE(consent.revoked_at IS NULL AND consent.accepted_at IS NOT NULL, FALSE)
                AS tracking_enabled
       FROM routes route
       LEFT JOIN driver_route_tracking_consents consent
         ON consent.route_id = route.id
        AND consent.tenant_id = route.tenant_id
        AND consent.driver_user_id = route.driver_id
       WHERE route.id = $1 AND route.tenant_id = $2
         AND route.driver_id = $3 AND route.status = 'en_curso'`,
      [routeId, authenticatedUser.tenantId, authenticatedUser.userId],
    );
    if (result.rowCount !== 1) {
      res.status(404).json({ error: "La ruta activa no está asignada a este chofer." });
      return;
    }
    res.status(200).json({ tracking_enabled: result.rows[0].tracking_enabled });
  } catch (error) {
    next(error);
  }
};

export const recordRouteLocation: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const routeId = req.params.routeId;
  const { latitude, longitude, accuracy_m: accuracy, captured_at: capturedAt } =
    req.body ?? {};
  const captureDate = typeof capturedAt === "string" ? new Date(capturedAt) : null;
  if (
    !authenticatedUser?.userId ||
    typeof routeId !== "string" ||
    !uuidPattern.test(routeId) ||
    !isValidCoordinate(latitude, longitude) ||
    typeof accuracy !== "number" ||
    !Number.isFinite(accuracy) ||
    accuracy < 0 ||
    accuracy > 500 ||
    !captureDate ||
    Number.isNaN(captureDate.getTime()) ||
    captureDate.getTime() > Date.now() + 60_000 ||
    captureDate.getTime() < Date.now() - 10 * 60_000
  ) {
    res.status(400).json({ error: "La ubicación, precisión o fecha de captura no son válidas." });
    return;
  }

  const tenantId = authenticatedUser.tenantId;
  const driverId = authenticatedUser.userId;
  let client: PoolClient | undefined;
  let transactionStarted = false;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    transactionStarted = true;

    const route = await client.query(
      `SELECT 1
       FROM routes route
       JOIN driver_route_tracking_consents consent
         ON consent.route_id = route.id
        AND consent.tenant_id = route.tenant_id
        AND consent.driver_user_id = route.driver_id
       WHERE route.id = $1 AND route.tenant_id = $2
         AND route.driver_id = $3 AND route.status = 'en_curso'
         AND consent.revoked_at IS NULL
       FOR UPDATE OF route`,
      [routeId, tenantId, driverId],
    );
    if (route.rowCount !== 1) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(403).json({
        error: "La ruta no está activa o el chofer no habilitó el seguimiento de ubicación.",
      });
      return;
    }

    const savedPosition = await client.query(
      `INSERT INTO route_live_positions
         (route_id, tenant_id, driver_user_id, position, latitude, longitude,
          accuracy_m, captured_at, received_at)
       VALUES ($1, $2, $3, ST_SetSRID(ST_MakePoint($5, $4), 4326)::geography,
               $4, $5, $6, $7, CURRENT_TIMESTAMP)
       ON CONFLICT (route_id) DO UPDATE
       SET position = EXCLUDED.position,
           latitude = EXCLUDED.latitude,
           longitude = EXCLUDED.longitude,
           accuracy_m = EXCLUDED.accuracy_m,
           captured_at = EXCLUDED.captured_at,
           received_at = CURRENT_TIMESTAMP
       WHERE route_live_positions.captured_at < EXCLUDED.captured_at`,
      [routeId, tenantId, driverId, latitude, longitude, accuracy, captureDate],
    );
    if (savedPosition.rowCount !== 1) {
      await client.query("COMMIT");
      transactionStarted = false;
      res.status(202).json({
        success: true,
        ignored: true,
        message: "Se ignoró una ubicación anterior a la última recibida.",
      });
      return;
    }

    const geofenceRadius = getPositiveNumber("TRACKING_GEOFENCE_METERS", 150);
    const currentPoint = "ST_SetSRID(ST_MakePoint($3, $2), 4326)::geography";
    if (accuracy <= geofenceRadius) {
      await client.query(
        `UPDATE route_stop_visits visit
         SET departed_at = CURRENT_TIMESTAMP,
             departure_latitude = $2,
             departure_longitude = $3
         FROM remitos rem
         LEFT JOIN client_warehouses warehouse
           ON warehouse.id = rem.client_warehouse_id
         WHERE visit.route_id = $1
           AND visit.stop_key = rem.id::text
           AND rem.route_id = visit.route_id
           AND visit.departed_at IS NULL
           AND COALESCE(rem.location, warehouse.geom) IS NOT NULL
           AND visit.arrival_at <= CURRENT_TIMESTAMP - INTERVAL '2 minutes'
           AND NOT ST_DWithin(
             COALESCE(rem.location, warehouse.geom)::geography,
             ${currentPoint},
             $4
           )`,
        [routeId, latitude, longitude, geofenceRadius * 1.5],
      );

      await client.query(
        `INSERT INTO route_stop_visits
           (tenant_id, route_id, stop_key, client_id, client_warehouse_id,
            stop_order, arrival_at, arrival_latitude, arrival_longitude)
         SELECT $1, rem.route_id, rem.id::text,
                COALESCE(rem.client_id, warehouse.client_id),
                rem.client_warehouse_id, rem.stop_order, CURRENT_TIMESTAMP, $2, $3
         FROM remitos rem
         LEFT JOIN client_warehouses warehouse
           ON warehouse.id = rem.client_warehouse_id
         WHERE rem.route_id = $4 AND rem.tenant_id = $1
           AND rem.status NOT IN ('entregado', 'parcial', 'rechazado')
           AND COALESCE(rem.location, warehouse.geom) IS NOT NULL
           AND ST_DWithin(
             COALESCE(rem.location, warehouse.geom)::geography,
             ${currentPoint},
             $5
           )
         ON CONFLICT (route_id, stop_key) DO NOTHING`,
        [tenantId, latitude, longitude, routeId, geofenceRadius],
      );

      await enqueueProximityAlerts(
        client,
        tenantId,
        routeId,
        latitude,
        longitude,
      );
    }

    await client.query("COMMIT");
    transactionStarted = false;
    setImmediate(() => {
      void processCustomerNotificationOutbox().catch((error: unknown) => {
        console.error("No se pudieron procesar notificaciones de proximidad:", error);
      });
    });
    res.status(202).json({ success: true, received_at: new Date().toISOString() });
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

async function enqueueProximityAlerts(
  client: PoolClient,
  tenantId: string,
  routeId: string,
  latitude: number,
  longitude: number,
): Promise<void> {
  const departed = await client.query<{ stop_order: number }>(
    `SELECT MAX(stop_order)::int AS stop_order
     FROM route_stop_visits
     WHERE route_id = $1 AND departed_at IS NOT NULL`,
    [routeId],
  );
  const lastDepartedOrder = departed.rows[0]?.stop_order ?? null;
  const speedKmh = getPositiveNumber("TRACKING_ETA_SPEED_KMH", 25);
  const stops = await client.query<{
    stop_key: string;
    stop_order: number | null;
    client_id: string;
    client_name: string;
    phone: string | null;
    channel: "whatsapp" | "sms";
    opted_in: boolean;
    remito_numbers: string[];
    distance_m: number;
  }>(
    `SELECT COALESCE(
              'warehouse:' || rem.client_warehouse_id::text,
              'client-address:' || customer.id::text || ':' ||
                lower(btrim(COALESCE(rem.address, '')))
            ) AS stop_key,
            MIN(rem.stop_order)::int AS stop_order,
            customer.id AS client_id,
            customer.client_name,
            customer.notification_phone AS phone,
            customer.notification_channel AS channel,
            customer.notification_opt_in AS opted_in,
            ARRAY_AGG(rem.remito_number ORDER BY rem.remito_number) AS remito_numbers,
            ST_Distance(
              ST_Centroid(ST_Collect(COALESCE(rem.location, warehouse.geom)))::geography,
              ST_SetSRID(ST_MakePoint($3, $2), 4326)::geography
            ) AS distance_m
     FROM remitos rem
     LEFT JOIN client_warehouses warehouse
       ON warehouse.id = rem.client_warehouse_id
     JOIN clients customer
       ON customer.id = COALESCE(rem.client_id, warehouse.client_id)
      AND customer.tenant_id = rem.tenant_id
     WHERE rem.route_id = $1 AND rem.tenant_id = $4
       AND rem.status NOT IN ('entregado', 'parcial', 'rechazado')
       AND customer.notification_opt_in = TRUE
       AND customer.notification_phone IS NOT NULL
       AND COALESCE(rem.location, warehouse.geom) IS NOT NULL
       AND NOT EXISTS (
         SELECT 1
         FROM customer_notification_outbox sent
         WHERE sent.route_id = rem.route_id
           AND sent.client_id = customer.id
           AND sent.notification_type = 'next_stop'
           AND sent.stop_key = COALESCE(
             'warehouse:' || rem.client_warehouse_id::text,
             'client-address:' || customer.id::text || ':' ||
               lower(btrim(COALESCE(rem.address, '')))
           )
       )
     GROUP BY customer.id, rem.client_warehouse_id, rem.address
     ORDER BY MIN(rem.stop_order) NULLS LAST, customer.client_name`,
    [routeId, latitude, longitude, tenantId],
  );

  for (const stop of stops.rows) {
    const estimatedMinutes = Math.max(
      1,
      Math.ceil((Number(stop.distance_m) / 1000 / speedKmh) * 60),
    );
    const withinNextTwoStops =
      lastDepartedOrder !== null &&
      stop.stop_order !== null &&
      stop.stop_order > lastDepartedOrder &&
      stop.stop_order <= lastDepartedOrder + 2;
    if (estimatedMinutes > 15 && !withinNextTwoStops) continue;

    await queueNextStopCustomerAlert(client, tenantId, routeId, {
      stopKey: stop.stop_key,
      clientId: stop.client_id,
      clientName: stop.client_name,
      phone: stop.phone!,
      channel: stop.channel,
      remitoNumbers: stop.remito_numbers,
      estimatedMinutes,
    });
  }
}

export const getPublicCustomerTracking: RequestHandler = async (req, res, next) => {
  const token = req.params.token;
  if (typeof token !== "string" || !publicTokenPattern.test(token)) {
    res.status(404).json({ error: "Seguimiento no encontrado o vencido." });
    return;
  }
  const tokenHash = createHash("sha256").update(token).digest("hex");
  try {
    const result = await pool.query(
      `SELECT route.route_code,
              route.status AS route_status,
              tracking_client.client_name,
              route.scheduled_date,
              route.scheduled_time,
              live.latitude,
              live.longitude,
              live.captured_at AS location_updated_at,
              COALESCE(customer_deliveries.deliveries, '[]'::json) AS deliveries
       FROM route_tracking_links link
       JOIN routes route
         ON route.id = link.route_id AND route.tenant_id = link.tenant_id
       JOIN clients tracking_client
         ON tracking_client.id = link.client_id
        AND tracking_client.tenant_id = link.tenant_id
       LEFT JOIN route_live_positions live
         ON live.route_id = route.id AND route.status = 'en_curso'
       LEFT JOIN LATERAL (
         SELECT json_agg(
                  json_build_object(
                    'remito_number', rem.remito_number,
                    'status', rem.status,
                    'address', rem.address,
                    'stop_order', rem.stop_order
                  ) ORDER BY rem.stop_order NULLS LAST, rem.remito_number
                ) AS deliveries
         FROM remitos rem
         LEFT JOIN client_warehouses warehouse
           ON warehouse.id = rem.client_warehouse_id
          AND warehouse.client_id = link.client_id
         WHERE rem.route_id = route.id
           AND rem.tenant_id = route.tenant_id
           AND (
             rem.client_id = link.client_id
             OR (rem.client_id IS NULL AND warehouse.id IS NOT NULL)
           )
       ) customer_deliveries ON TRUE
       WHERE link.token_hash = $1
         AND link.expires_at > CURRENT_TIMESTAMP`,
      [tokenHash],
    );
    if (result.rowCount !== 1) {
      res.status(404).json({ error: "Seguimiento no encontrado o vencido." });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json(result.rows[0]);
  } catch (error) {
    next(error);
  }
};

export const getDockDwellRanking: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const from = req.query.from;
  const to = req.query.to;
  if (
    !authenticatedUser ||
    (from !== undefined && !isValidDate(from)) ||
    (to !== undefined && !isValidDate(to)) ||
    (typeof from === "string" && typeof to === "string" && from > to)
  ) {
    res.status(400).json({ error: "El rango de fechas no es válido." });
    return;
  }
  try {
    const alertThresholdMinutes = getPositiveNumber("DOCK_DWELL_ALERT_MINUTES", 60);
    const result = await pool.query(
      `WITH completed_visits AS (
         SELECT visit.route_id, visit.tenant_id, visit.client_id,
                visit.client_warehouse_id, visit.arrival_at, visit.departed_at,
                MIN(rem.address) AS address
         FROM route_stop_visits visit
         JOIN remitos rem
           ON rem.id::text = visit.stop_key AND rem.tenant_id = visit.tenant_id
         WHERE visit.tenant_id = $1 AND visit.departed_at IS NOT NULL
           AND ($2::date IS NULL OR visit.arrival_at::date >= $2::date)
           AND ($3::date IS NULL OR visit.arrival_at::date <= $3::date)
         GROUP BY visit.route_id, visit.tenant_id, visit.client_id,
                  visit.client_warehouse_id, visit.arrival_at, visit.departed_at,
                  COALESCE(
                    'warehouse:' || visit.client_warehouse_id::text,
                    'client-address:' || COALESCE(visit.client_id::text, '') || ':' ||
                      lower(btrim(rem.address))
                  )
       )
       SELECT COALESCE(customer.client_name, 'Cliente no identificado') AS client_name,
              COALESCE(warehouse.branch_name, visit.address, 'Destino sin sucursal') AS warehouse_name,
              COUNT(*)::int AS completed_visits,
              ROUND(AVG(EXTRACT(EPOCH FROM (visit.departed_at - visit.arrival_at)) / 60))::int
                AS average_dwell_minutes,
              MAX(ROUND(EXTRACT(EPOCH FROM (visit.departed_at - visit.arrival_at)) / 60))::int
                AS maximum_dwell_minutes
       FROM completed_visits visit
       LEFT JOIN clients customer
         ON customer.id = visit.client_id AND customer.tenant_id = visit.tenant_id
       LEFT JOIN client_warehouses warehouse
         ON warehouse.id = visit.client_warehouse_id
       GROUP BY customer.client_name, warehouse.branch_name, visit.address
       ORDER BY AVG(EXTRACT(EPOCH FROM (visit.departed_at - visit.arrival_at)) / 60) DESC
       LIMIT 100`,
      [authenticatedUser.tenantId, from ?? null, to ?? null],
    );
    res.status(200).json({
      alert_threshold_minutes: alertThresholdMinutes,
      rankings: result.rows.map((row) => ({
        ...row,
        alert: Number(row.average_dwell_minutes) >= alertThresholdMinutes,
      })),
    });
  } catch (error) {
    next(error);
  }
};
