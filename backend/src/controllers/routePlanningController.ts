import type { RequestHandler } from "express";
import type { PoolClient } from "pg";
import pool from "../config/db";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const maximumStops = 500;

interface RouteStop {
  id: string;
  receiving_start: string | null;
  receiving_end: string | null;
  receiving_start_2: string | null;
  receiving_end_2: string | null;
  receives_in_transit: boolean;
  route_urgent: boolean;
  distance_from_origin_m: number | null;
  address: string;
}

export const orderRouteStops: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const routeId = req.params.routeId;
  const { mode, remito_ids: requestedIds, urgent_remito_ids: urgentIds = [] } =
    req.body ?? {};
  const hasUrgentList = Object.prototype.hasOwnProperty.call(
    req.body ?? {},
    "urgent_remito_ids",
  );

  if (
    !authenticatedUser ||
    typeof routeId !== "string" ||
    !uuidPattern.test(routeId) ||
    (mode !== "automatic" && mode !== "manual") ||
    (mode === "manual" &&
      (!Array.isArray(requestedIds) ||
        requestedIds.length === 0 ||
        requestedIds.length > maximumStops ||
        !requestedIds.every((id: unknown) => typeof id === "string" && uuidPattern.test(id)) ||
        new Set(requestedIds).size !== requestedIds.length)) ||
    !Array.isArray(urgentIds) ||
    !urgentIds.every((id: unknown) => typeof id === "string" && uuidPattern.test(id)) ||
    urgentIds.length > maximumStops ||
    new Set(urgentIds).size !== urgentIds.length
  ) {
    res.status(400).json({ error: "El modo y la lista de paradas de la ruta no son válidos." });
    return;
  }

  const tenantId = authenticatedUser.tenantId;
  let client: PoolClient | undefined;
  let transactionStarted = false;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    transactionStarted = true;
    const route = await client.query(
      `SELECT 1
       FROM routes
       WHERE id = $1 AND tenant_id = $2 AND status IN ('planificada', 'en_curso')
       FOR UPDATE`,
      [routeId, tenantId],
    );
    if (route.rowCount !== 1) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(404).json({ error: "La ruta abierta no existe en esta empresa." });
      return;
    }

    const stops = await client.query<RouteStop>(
      `SELECT rem.id,
              COALESCE(cw.receiving_start, c.receiving_start)::text AS receiving_start,
              COALESCE(cw.receiving_end, c.receiving_end)::text AS receiving_end,
              COALESCE(cw.receiving_start_2, c.receiving_start_2)::text AS receiving_start_2,
              COALESCE(cw.receiving_end_2, c.receiving_end_2)::text AS receiving_end_2,
              COALESCE(cw.receives_in_transit, c.receives_in_transit, TRUE) AS receives_in_transit,
              rem.route_urgent,
              CASE
                WHEN origin.geom IS NULL OR COALESCE(rem.location, cw.geom) IS NULL THEN NULL
                ELSE ST_Distance(
                  origin.geom::geography,
                  COALESCE(rem.location, cw.geom)::geography
                )
              END AS distance_from_origin_m,
              rem.address
       FROM remitos rem
       LEFT JOIN LATERAL (
         SELECT candidate.*
         FROM clients candidate
         WHERE candidate.tenant_id = rem.tenant_id
           AND (
             candidate.id = rem.client_id
             OR (
               rem.client_id IS NULL
               AND LOWER(BTRIM(candidate.client_name)) =
                   LOWER(BTRIM(rem.client_name))
               AND (
                 SELECT COUNT(*)
                 FROM clients matching
                 WHERE matching.tenant_id = rem.tenant_id
                   AND LOWER(BTRIM(matching.client_name)) =
                       LOWER(BTRIM(rem.client_name))
               ) = 1
             )
           )
         ORDER BY (candidate.id = rem.client_id) DESC
         LIMIT 1
       ) c ON TRUE
       LEFT JOIN client_warehouses cw
         ON cw.id = rem.client_warehouse_id AND cw.client_id = c.id
       LEFT JOIN routes r
         ON r.id = rem.route_id AND r.tenant_id = rem.tenant_id
       LEFT JOIN tenant_warehouses origin
         ON origin.id = r.origin_warehouse_id AND origin.tenant_id = r.tenant_id
       WHERE rem.route_id = $1 AND rem.tenant_id = $2
         AND rem.status NOT IN ('entregado', 'rechazado', 'parcial')
       FOR UPDATE OF rem`,
      [routeId, tenantId],
    );
    if (stops.rowCount === 0) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({ error: "La ruta no tiene entregas pendientes para ordenar." });
      return;
    }
    if (stops.rows.length > maximumStops) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({
        error: `La ruta supera el máximo de ${maximumStops} paradas que se pueden ordenar en una operación.`,
      });
      return;
    }

    let orderedIds: string[];
    if (mode === "manual") {
      if (
        requestedIds.length !== stops.rowCount ||
        stops.rows.some((stop) => !requestedIds.includes(stop.id))
      ) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        res.status(400).json({
          error: "El orden manual debe incluir una sola vez cada remito pendiente de la ruta.",
        });
        return;
      }
      orderedIds = requestedIds;
    } else {
      if (urgentIds.some((id: string) => !stops.rows.some((stop) => stop.id === id))) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        res.status(400).json({ error: "La lista de urgencias incluye remitos que no están pendientes en esta ruta." });
        return;
      }
      orderedIds = [...stops.rows]
        .sort((left, right) => {
          const leftUrgent = urgentIds.includes(left.id) || left.route_urgent;
          const rightUrgent = urgentIds.includes(right.id) || right.route_urgent;
          if (leftUrgent !== rightUrgent) return leftUrgent ? -1 : 1;
          if (left.receives_in_transit !== right.receives_in_transit) {
            return left.receives_in_transit ? 1 : -1;
          }
          const leftStart = left.receiving_start ?? left.receiving_start_2 ?? "99:99";
          const rightStart = right.receiving_start ?? right.receiving_start_2 ?? "99:99";
          if (leftStart !== rightStart) return leftStart.localeCompare(rightStart);
          const leftEnd = left.receiving_end ?? left.receiving_end_2 ?? "99:99";
          const rightEnd = right.receiving_end ?? right.receiving_end_2 ?? "99:99";
          if (leftEnd !== rightEnd) return leftEnd.localeCompare(rightEnd);
          const leftDistance = left.distance_from_origin_m ?? Number.POSITIVE_INFINITY;
          const rightDistance = right.distance_from_origin_m ?? Number.POSITIVE_INFINITY;
          if (leftDistance !== rightDistance) return leftDistance - rightDistance;
          return left.address.localeCompare(right.address, "es");
        })
        .map((stop) => stop.id);
    }

    if (hasUrgentList) {
      await client.query(
        `UPDATE remitos
         SET route_urgent = id = ANY($2::uuid[])
         WHERE route_id = $1 AND tenant_id = $3
           AND status NOT IN ('entregado', 'rechazado', 'parcial')`,
        [routeId, urgentIds, tenantId],
      );
    }
    await client.query(
      `UPDATE remitos rem
       SET stop_order = ordered.position
       FROM unnest($2::uuid[]) WITH ORDINALITY AS ordered(id, position)
       WHERE rem.id = ordered.id
         AND rem.route_id = $1
         AND rem.tenant_id = $3`,
      [routeId, orderedIds, tenantId],
    );
    await client.query("COMMIT");
    transactionStarted = false;

    const orderedStops = await pool.query(
      `SELECT rem.id, rem.remito_number, rem.client_name, rem.address,
              rem.status,
              rem.stop_order, rem.route_urgent,
              COALESCE(cw.receiving_start, c.receiving_start)::text AS receiving_start,
              COALESCE(cw.receiving_end, c.receiving_end)::text AS receiving_end,
              COALESCE(cw.receiving_start_2, c.receiving_start_2)::text AS receiving_start_2,
              COALESCE(cw.receiving_end_2, c.receiving_end_2)::text AS receiving_end_2,
              COALESCE(cw.receives_in_transit, c.receives_in_transit, TRUE) AS receives_in_transit,
              CASE
                WHEN origin.geom IS NULL OR COALESCE(rem.location, cw.geom) IS NULL THEN NULL
                ELSE ST_Distance(origin.geom::geography,
                     COALESCE(rem.location, cw.geom)::geography)
              END AS distance_from_origin_m
       FROM remitos rem
       LEFT JOIN LATERAL (
         SELECT candidate.*
         FROM clients candidate
         WHERE candidate.tenant_id = rem.tenant_id
           AND (
             candidate.id = rem.client_id
             OR (
               rem.client_id IS NULL
               AND LOWER(BTRIM(candidate.client_name)) =
                   LOWER(BTRIM(rem.client_name))
               AND (
                 SELECT COUNT(*)
                 FROM clients matching
                 WHERE matching.tenant_id = rem.tenant_id
                   AND LOWER(BTRIM(matching.client_name)) =
                       LOWER(BTRIM(rem.client_name))
               ) = 1
             )
           )
         ORDER BY (candidate.id = rem.client_id) DESC
         LIMIT 1
       ) c ON TRUE
       LEFT JOIN client_warehouses cw ON cw.id = rem.client_warehouse_id AND cw.client_id = c.id
       JOIN routes r ON r.id = rem.route_id AND r.tenant_id = rem.tenant_id
       LEFT JOIN tenant_warehouses origin
         ON origin.id = r.origin_warehouse_id AND origin.tenant_id = r.tenant_id
       WHERE rem.route_id = $1 AND rem.tenant_id = $2
       ORDER BY rem.stop_order NULLS LAST, rem.created_at, rem.remito_number`,
      [routeId, tenantId],
    );
    res.status(200).json({
      message: mode === "automatic"
        ? "Paradas ordenadas por urgencia, recepción, restricciones y cercanía al depósito."
        : "Orden manual de paradas guardado.",
      mode,
      stops: orderedStops.rows,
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
