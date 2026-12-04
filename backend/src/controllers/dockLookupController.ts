import type { RequestHandler } from "express";
import pool from "../config/db";

export const lookupDockByPlate: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const plate =
    typeof req.query.plate === "string" ? req.query.plate.trim().toUpperCase() : "";
  if (!authenticatedUser || plate.length < 3 || plate.length > 20) {
    res.status(400).json({ error: "Ingresá una patente válida para buscar el despacho." });
    return;
  }

  try {
    const result = await pool.query(
      `SELECT
         r.id AS route_id,
         r.route_code,
         r.scheduled_date,
         r.status AS route_status,
         dispatch_audit.status AS dispatch_audit_status,
         v.id AS vehicle_id,
         v.carrier_id,
         v.plate,
         v.vehicle_type,
         v.vtv_expiration_date,
         v.insurance_expiration_date,
         COALESCE(type_capacity.max_weight_kg, v.max_weight_kg) AS max_weight_kg,
         COALESCE(type_capacity.max_volume_m3, v.max_volume_m3) AS max_volume_m3,
         COALESCE(type_capacity.max_pallets, 0) AS max_pallets,
         r.occupancy_mode,
         profile.id AS driver_profile_id,
         COALESCE(profile.name, u.full_name) AS driver_name,
         COALESCE(profile.user_id, u.id) AS driver_user_id,
         COALESCE(profile.license_expiration, u.driver_license_expiration_date)
           AS license_expiration_date,
         COALESCE(c.name, r.carrier_company, v.carrier_company) AS carrier_company,
         COALESCE(SUM(rem.weight_kg), 0)::numeric(12, 2) AS route_weight_kg,
         COALESCE(SUM(rem.volume_m3), 0)::numeric(12, 3) AS route_volume_m3,
         COALESCE(SUM(rem.pallets_count), 0)::integer AS route_pallets_count,
         COALESCE(
           json_agg(
             json_build_object(
               'id', rem.id,
               'remito_number', rem.remito_number,
               'client_name', rem.client_name,
               'address', rem.address,
               'status', rem.status,
               'stop_order', rem.stop_order,
               'weight_kg', rem.weight_kg,
               'packages_count', rem.packages_count,
               'pallets_count', rem.pallets_count,
               'volume_m3', rem.volume_m3,
               'pending_adjustment', (
                 SELECT json_build_object(
                   'id', adjustment.id,
                   'original_values', adjustment.original_values,
                   'proposed_values', adjustment.proposed_values,
                   'reason', adjustment.reason,
                   'requested_by', adjustment.requested_by,
                   'requested_by_name', requester.full_name,
                   'requested_at', adjustment.requested_at
                 )
                 FROM dock_remito_adjustments adjustment
                 LEFT JOIN users requester
                   ON requester.id = adjustment.requested_by
                  AND requester.tenant_id = adjustment.tenant_id
                 WHERE adjustment.remito_id = rem.id
                   AND adjustment.tenant_id = rem.tenant_id
                   AND adjustment.status = 'pending'
                 ORDER BY adjustment.requested_at DESC
                 LIMIT 1
               )
             ) ORDER BY rem.stop_order NULLS LAST, rem.created_at, rem.remito_number
           ) FILTER (WHERE rem.id IS NOT NULL),
           '[]'::json
         ) AS remitos,
         COALESCE((
           SELECT json_agg(
             json_build_object(
               'id', report.id,
               'carrier_id', report.carrier_id,
               'carrier_company', report.carrier_company,
               'vehicle_id', report.vehicle_id,
               'driver_user_id', report.driver_user_id,
               'plate', report.plate,
               'driver_name', report.driver_name,
               'vtv_valid', report.vtv_valid,
               'insurance_valid', report.insurance_valid,
               'license_valid', report.license_valid,
               'comments', report.comments,
               'created_at', report.created_at,
               'created_by_name', inspector.full_name
             ) ORDER BY report.created_at DESC
           )
           FROM dock_nonconformity_reports report
           LEFT JOIN users inspector
             ON inspector.id = report.created_by
            AND inspector.tenant_id = report.tenant_id
           WHERE report.tenant_id = r.tenant_id AND report.route_id = r.id
         ), '[]'::json) AS nonconformity_reports,
         v.vtv_expiration_date >= r.scheduled_date AS vtv_valid,
         v.insurance_expiration_date >= r.scheduled_date AS insurance_valid,
         COALESCE(profile.license_expiration, u.driver_license_expiration_date)
           >= r.scheduled_date AS license_valid,
         COALESCE((
           SELECT CASE
                    WHEN bool_or(client.dispatch_control_mode = 'doble_control')
                      THEN 'doble_control'
                    ELSE 'control_unico'
                  END
           FROM remitos route_rem
           LEFT JOIN clients client
             ON client.tenant_id = route_rem.tenant_id
            AND (
              client.id = route_rem.client_id
              OR (
                route_rem.client_id IS NULL
                AND lower(btrim(client.client_name)) = lower(btrim(route_rem.client_name))
              )
            )
           WHERE route_rem.route_id = r.id AND route_rem.tenant_id = r.tenant_id
         ), 'control_unico') AS dispatch_control_mode
       FROM vehicles v
       JOIN routes r ON r.vehicle_id = v.id AND r.tenant_id = v.tenant_id
       LEFT JOIN tenant_vehicle_type_capacities type_capacity
         ON type_capacity.tenant_id = v.tenant_id
        AND type_capacity.vehicle_type_key = lower(btrim(v.vehicle_type))
       LEFT JOIN carrier_companies c ON c.id = v.carrier_id AND c.tenant_id = v.tenant_id
       LEFT JOIN users u ON u.id = r.driver_id AND u.tenant_id = r.tenant_id
       LEFT JOIN drivers profile
         ON profile.user_id = u.id AND profile.tenant_id = u.tenant_id
       LEFT JOIN LATERAL (
         SELECT audit.status
         FROM dispatch_audits audit
         WHERE audit.route_id = r.id AND audit.tenant_id = r.tenant_id
           AND audit.status <> 'rechazado'
         ORDER BY audit.created_at DESC
         LIMIT 1
       ) dispatch_audit ON TRUE
       LEFT JOIN remitos rem ON rem.route_id = r.id AND rem.tenant_id = r.tenant_id
       WHERE v.tenant_id = $1
         AND UPPER(BTRIM(v.plate)) = $2
         AND r.status IN ('planificada', 'en_curso')
         AND (
           r.status = 'en_curso'
           OR r.scheduled_date >=
              (CURRENT_TIMESTAMP AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
         )
       GROUP BY r.id, v.id, profile.id, u.id, c.id,
                dispatch_audit.status,
                type_capacity.max_weight_kg, type_capacity.max_volume_m3,
                type_capacity.max_pallets
       ORDER BY r.scheduled_date
       LIMIT 10`,
      [authenticatedUser.tenantId, plate],
    );
    if (result.rowCount === 0) {
      res.status(404).json({ error: "No hay una ruta activa o futura para esa patente." });
      return;
    }
    res.status(200).json({ candidates: result.rows });
  } catch (error) {
    next(error);
  }
};
