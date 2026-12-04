import type { RequestHandler } from "express";
import pool from "../config/db";

const routeTokenPattern = /^ROUTE-[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const getRouteByQrToken: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const routeToken = req.params.routeToken;

  if (!authenticatedUser?.userId) {
    res.status(401).json({ error: "El token de autenticación no identifica al chofer." });
    return;
  }

  if (typeof routeToken !== "string" || !routeTokenPattern.test(routeToken)) {
    res.status(400).json({ error: "El código QR de la hoja de ruta no es válido." });
    return;
  }

  try {
    const result = await pool.query(
      `SELECT
         r.id AS route_id,
         r.route_code,
         r.scheduled_date,
         r.scheduled_time,
         r.status AS route_status,
         r.carrier_company,
         r.carrier_id,
         r.origin_warehouse_id,
         MAX(origin.name) AS origin_warehouse_name,
         r.vehicle_id,
         r.driver_id,
         COALESCE(
           json_agg(
             json_build_object(
               'id', rem.id,
               'remito_number', rem.remito_number,
               'client_name', COALESCE(c.client_name, rem.client_name),
               'client_warehouse_name', cw.branch_name,
               'address', rem.address,
               'stop_order', rem.stop_order,
               'route_urgent', rem.route_urgent,
               'receiving_start', COALESCE(cw.receiving_start, c.receiving_start),
               'receiving_end', COALESCE(cw.receiving_end, c.receiving_end),
               'receiving_start_2', COALESCE(cw.receiving_start_2, c.receiving_start_2),
               'receiving_end_2', COALESCE(cw.receiving_end_2, c.receiving_end_2),
               'receives_in_transit', COALESCE(cw.receives_in_transit, c.receives_in_transit),
               'weight_kg', rem.weight_kg,
               'volume_m3', rem.volume_m3,
               'pallets_count', rem.pallets_count,
               'status', rem.status
             ) ORDER BY rem.stop_order NULLS LAST, rem.created_at, rem.remito_number
           ) FILTER (WHERE rem.id IS NOT NULL),
           '[]'::json
         ) AS remitos
       FROM routes r
       LEFT JOIN tenant_warehouses origin
         ON origin.id = r.origin_warehouse_id
        AND origin.tenant_id = r.tenant_id
       LEFT JOIN remitos rem
         ON rem.route_id = r.id
        AND rem.tenant_id = r.tenant_id
       LEFT JOIN clients c
         ON c.id = rem.client_id
        AND c.tenant_id = rem.tenant_id
       LEFT JOIN client_warehouses cw
         ON cw.id = rem.client_warehouse_id
        AND cw.client_id = c.id
       WHERE r.qr_code_token = $1
         AND r.tenant_id = $2
         AND r.driver_id = $3
         AND r.status IN ('planificada', 'en_curso')
       GROUP BY r.id`,
      [routeToken, authenticatedUser.tenantId, authenticatedUser.userId],
    );

    if (result.rowCount !== 1) {
      res.status(404).json({ error: "Hoja de ruta no encontrada o no asignada a este chofer." });
      return;
    }

    res.status(200).json(result.rows[0]);
  } catch (error) {
    next(error);
  }
};
