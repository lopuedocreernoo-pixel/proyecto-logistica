import type { RequestHandler } from "express";
import type { PoolClient } from "pg";
import pool from "../config/db";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const incidentTypes = new Set([
  "mechanical_failure",
  "tire_failure",
  "traffic_accident",
  "access_problem",
  "other",
]);

export const reportRouteIncident: RequestHandler = async (req, res, next) => {
  const user = res.locals.authenticatedUser;
  const routeId = req.params.routeId;
  const {
    remito_id: remitoId,
    incident_type: incidentType,
    details,
    impact_delay_minutes: impactDelayMinutes,
    delivery_point_cancelled: deliveryPointCancelled,
  } = req.body ?? {};

  if (
    !user?.tenantId ||
    !user.userId ||
    typeof routeId !== "string" ||
    !uuidPattern.test(routeId) ||
    (remitoId !== undefined && remitoId !== null &&
      (typeof remitoId !== "string" || !uuidPattern.test(remitoId))) ||
    typeof incidentType !== "string" ||
    !incidentTypes.has(incidentType) ||
    typeof details !== "string" ||
    details.trim().length === 0 ||
    details.trim().length > 2000 ||
    !Number.isInteger(impactDelayMinutes) ||
    impactDelayMinutes < 0 ||
    impactDelayMinutes > 10080 ||
    typeof deliveryPointCancelled !== "boolean"
  ) {
    res.status(400).json({ error: "Completá un tipo, detalle e impacto válidos para la incidencia." });
    return;
  }

  let client: PoolClient | undefined;
  let transactionStarted = false;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    transactionStarted = true;
    const route = await client.query<{ status: string }>(
      `SELECT status
       FROM routes
       WHERE id = $1 AND tenant_id = $2
       FOR UPDATE`,
      [routeId, user.tenantId],
    );
    if (route.rowCount !== 1) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(404).json({ error: "Hoja de ruta no encontrada." });
      return;
    }
    if (route.rows[0].status !== "en_curso") {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({ error: "Solo se pueden registrar incidencias de viajes en tránsito." });
      return;
    }
    if (remitoId) {
      const remito = await client.query(
        `SELECT 1 FROM remitos
         WHERE id = $1 AND tenant_id = $2 AND route_id = $3
         FOR UPDATE`,
        [remitoId, user.tenantId, routeId],
      );
      if (remito.rowCount !== 1) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        res.status(400).json({ error: "El remito indicado no pertenece a esta ruta." });
        return;
      }
    }

    const incident = await client.query<{ id: string; reported_at: Date }>(
      `INSERT INTO route_operational_incidents
        (tenant_id, route_id, remito_id, incident_type, details, reported_by,
         impact_delay_minutes, delivery_point_cancelled)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, reported_at`,
      [
        user.tenantId,
        routeId,
        remitoId ?? null,
        incidentType,
        details.trim(),
        user.userId,
        impactDelayMinutes,
        deliveryPointCancelled,
      ],
    );
    await client.query(
      `INSERT INTO route_status_events
        (tenant_id, route_id, from_status, to_status, changed_by, reason, event_type)
       VALUES ($1, $2, 'en_curso', 'en_curso', $3, $4, 'incidencia_en_calle')`,
      [user.tenantId, routeId, user.userId, `Incidencia ${incidentType}: ${details.trim()}`],
    );
    await client.query("COMMIT");
    transactionStarted = false;
    res.status(201).json({
      message: "Incidencia de ruta registrada.",
      incident_id: incident.rows[0].id,
      reported_at: incident.rows[0].reported_at,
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
