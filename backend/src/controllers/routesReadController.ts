import type { RequestHandler } from "express";
import pool from "../config/db";

const maximumRouteRows = 100;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;

function isValidDate(value: unknown): value is string {
  if (typeof value !== "string" || !datePattern.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

const routeRemitosJson = `
  COALESCE(
    json_agg(
      json_build_object(
        'id', rem.id,
        'remito_number', rem.remito_number,
        'client_name', COALESCE(c.client_name, rem.client_name),
        'address', rem.address,
        'client_warehouse_name', cw.branch_name,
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
        'latitude', ST_Y(COALESCE(rem.location, cw.geom)),
        'longitude', ST_X(COALESCE(rem.location, cw.geom)),
        'status', CASE
          WHEN delivery_event.status = 'rechazado_total'
            AND rem.route_id IS DISTINCT FROM r.id THEN 'rechazado'
          ELSE rem.status
        END,
        'delivered_at', delivery_event.event_timestamp_utc,
        'reason_code', delivery_event.reason_code,
        'custom_reason', delivery_event.custom_reason,
        'notes', delivery_event.notes,
        'recorded_by_name', delivery_event.recorded_by_name,
        'administrative_closure_reason', delivery_event.administrative_closure_reason,
        'administrative_closure_by_name', delivery_event.administrative_closure_by_name,
        'pdf_url', delivery_event.pdf_report_url,
        'photo_url', delivery_event.photo_evidence_url,
        'delivery_latitude', delivery_event.latitude,
        'delivery_longitude', delivery_event.longitude
      ) ORDER BY rem.stop_order NULLS LAST, rem.created_at, rem.remito_number
    ) FILTER (WHERE rem.id IS NOT NULL),
    '[]'::json
  ) AS remitos`;

const routeJoins = `
  LEFT JOIN remitos rem
    ON rem.tenant_id = r.tenant_id
   AND (
     rem.route_id = r.id
     OR EXISTS (
       SELECT 1
       FROM delivery_events historical_event
       WHERE historical_event.tenant_id = r.tenant_id
         AND historical_event.route_id = r.id
         AND historical_event.remito_id = rem.id
         AND historical_event.status = 'rechazado_total'
     )
   )
  LEFT JOIN clients c
    ON c.id = rem.client_id AND c.tenant_id = rem.tenant_id
  LEFT JOIN client_warehouses cw
    ON cw.id = rem.client_warehouse_id AND cw.client_id = c.id
  LEFT JOIN LATERAL (
    SELECT event.event_timestamp_utc, event.status, event.reason_code, event.custom_reason,
           event.notes, event.pdf_report_url, event.photo_evidence_url,
           event.latitude, event.longitude, recorder.full_name AS recorded_by_name,
           closure.reason AS administrative_closure_reason,
           closer.full_name AS administrative_closure_by_name
    FROM delivery_events event
    LEFT JOIN users recorder
      ON recorder.id = event.recorded_by_user_id
     AND recorder.tenant_id = event.tenant_id
    LEFT JOIN route_administrative_closures closure
      ON closure.id = event.administrative_closure_id
     AND closure.tenant_id = event.tenant_id
    LEFT JOIN users closer
      ON closer.id = closure.closed_by
     AND closer.tenant_id = closure.tenant_id
    WHERE event.tenant_id = r.tenant_id
      AND event.route_id = r.id
      AND event.remito_id = rem.id
    ORDER BY event.event_timestamp_utc DESC, event.id DESC
    LIMIT 1
  ) delivery_event ON TRUE`;

export const getTodayRoutesForDriver: RequestHandler = async (_req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  if (!authenticatedUser?.userId) {
    res.status(401).json({ error: "El token no identifica al chofer." });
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
         r.vehicle_id,
         r.driver_id,
         r.qr_code_token,
         r.origin_warehouse_id,
         origin.name AS origin_warehouse_name,
         ST_Y(origin.geom) AS origin_latitude,
         ST_X(origin.geom) AS origin_longitude,
         (
           SELECT json_build_object(
             'id', closure.id,
             'reason', closure.reason,
             'closed_at', closure.closed_at,
             'closed_by_name', closer.full_name,
             'attachments', COALESCE(
               (
                 SELECT json_agg(
                   json_build_object(
                     'id', attachment.id,
                     'original_filename', attachment.original_filename,
                     'content_type', attachment.content_type,
                     'file_size', attachment.file_size,
                     'uploaded_at', attachment.uploaded_at
                   ) ORDER BY attachment.uploaded_at, attachment.id
                 )
                 FROM route_closure_attachments attachment
                 WHERE attachment.closure_id = closure.id
               ),
               '[]'::json
             )
           )
           FROM route_administrative_closures closure
           LEFT JOIN users closer
             ON closer.id = closure.closed_by
            AND closer.tenant_id = closure.tenant_id
           WHERE closure.tenant_id = r.tenant_id
             AND closure.route_id = r.id
           LIMIT 1
         ) AS administrative_closure,
         ${routeRemitosJson}
       FROM routes r
       LEFT JOIN tenant_warehouses origin
         ON origin.id = r.origin_warehouse_id
        AND origin.tenant_id = r.tenant_id
       ${routeJoins}
       WHERE r.tenant_id = $1
         AND r.driver_id = $2
         AND r.scheduled_date = CURRENT_DATE
         AND r.status IN ('planificada', 'en_curso')
       GROUP BY r.id, origin.name, origin.geom
       ORDER BY r.status DESC, r.route_code
       LIMIT ${maximumRouteRows}`,
      [authenticatedUser.tenantId, authenticatedUser.userId],
    );
    res.status(200).json({ routes: result.rows });
  } catch (error) {
    next(error);
  }
};

export const getTenantRoutes: RequestHandler = async (_req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  if (!authenticatedUser) {
    res.status(401).json({ error: "Se requiere autenticación." });
    return;
  }

  const from = _req.query.from;
  const to = _req.query.to;
  if (
    (from !== undefined || to !== undefined) &&
    (!isValidDate(from) || !isValidDate(to) || from > to)
  ) {
    res.status(400).json({
      error: "El filtro requiere fechas válidas en formato AAAA-MM-DD y desde no puede ser posterior a hasta.",
    });
    return;
  }

  try {
    const result = await pool.query(
      `SELECT
         r.id AS route_id,
         r.route_code,
         r.scheduled_date,
         r.scheduled_time,
         CASE
           WHEN r.status IN ('completada', 'cancelada') THEN r.status
           WHEN (
             SELECT CASE
                      WHEN nonconformity.vehicle_id = r.vehicle_id
                        AND (NOT nonconformity.vtv_valid OR NOT nonconformity.insurance_valid)
                        THEN TRUE
                      WHEN nonconformity.driver_user_id = r.driver_id
                        AND NOT nonconformity.license_valid
                        THEN TRUE
                      ELSE FALSE
                    END
             FROM dock_nonconformity_reports nonconformity
             WHERE nonconformity.tenant_id = r.tenant_id
               AND nonconformity.route_id = r.id
             ORDER BY nonconformity.created_at DESC, nonconformity.id DESC
             LIMIT 1
           ) THEN 'bloqueada'
           WHEN (
             SELECT audit.status
             FROM dispatch_audits audit
             WHERE audit.tenant_id = r.tenant_id
               AND audit.route_id = r.id
               AND audit.status <> 'rechazado'
             ORDER BY audit.created_at DESC
             LIMIT 1
           ) = 'aprobado' THEN 'en_curso'
           ELSE r.status
         END AS route_status,
         r.carrier_company,
         r.carrier_id,
         r.vehicle_id,
         v.plate,
         r.driver_id,
         u.full_name AS driver_name,
         r.origin_warehouse_id,
         origin.name AS origin_warehouse_name,
         (
           SELECT json_build_object(
             'id', closure.id,
             'reason', closure.reason,
             'closed_at', closure.closed_at,
             'closed_by_name', closer.full_name,
             'attachments', COALESCE(
               (
                 SELECT json_agg(
                   json_build_object(
                     'id', attachment.id,
                     'original_filename', attachment.original_filename,
                     'content_type', attachment.content_type,
                     'file_size', attachment.file_size,
                     'uploaded_at', attachment.uploaded_at
                   ) ORDER BY attachment.uploaded_at, attachment.id
                 )
                 FROM route_closure_attachments attachment
                 WHERE attachment.closure_id = closure.id
               ),
               '[]'::json
             )
           )
           FROM route_administrative_closures closure
           LEFT JOIN users closer
             ON closer.id = closure.closed_by
            AND closer.tenant_id = closure.tenant_id
           WHERE closure.tenant_id = r.tenant_id
             AND closure.route_id = r.id
           LIMIT 1
         ) AS administrative_closure,
         (
           SELECT json_build_object(
             'id', nonconformity.id,
             'vehicle_id', nonconformity.vehicle_id,
             'driver_user_id', nonconformity.driver_user_id,
             'plate', nonconformity.plate,
             'driver_name', nonconformity.driver_name,
             'vtv_valid', nonconformity.vtv_valid,
             'insurance_valid', nonconformity.insurance_valid,
             'license_valid', nonconformity.license_valid,
             'comments', nonconformity.comments,
             'created_at', nonconformity.created_at,
             'created_by_name', inspector.full_name
           )
           FROM dock_nonconformity_reports nonconformity
           LEFT JOIN users inspector
             ON inspector.id = nonconformity.created_by
            AND inspector.tenant_id = nonconformity.tenant_id
           WHERE nonconformity.tenant_id = r.tenant_id
             AND nonconformity.route_id = r.id
             AND (
               (
                 nonconformity.vehicle_id = r.vehicle_id
                 AND (NOT nonconformity.vtv_valid OR NOT nonconformity.insurance_valid)
               )
               OR (
                 nonconformity.driver_user_id = r.driver_id
                 AND NOT nonconformity.license_valid
               )
             )
           ORDER BY nonconformity.created_at DESC, nonconformity.id DESC
           LIMIT 1
         ) AS blocking_report,
         ${routeRemitosJson}
       FROM routes r
       LEFT JOIN vehicles v ON v.id = r.vehicle_id AND v.tenant_id = r.tenant_id
       LEFT JOIN users u ON u.id = r.driver_id AND u.tenant_id = r.tenant_id
       LEFT JOIN tenant_warehouses origin
         ON origin.id = r.origin_warehouse_id
        AND origin.tenant_id = r.tenant_id
       ${routeJoins}
       WHERE r.tenant_id = $1
         AND r.scheduled_date BETWEEN COALESCE($2::date, CURRENT_DATE)
                                  AND COALESCE($3::date, CURRENT_DATE)
       GROUP BY r.id, v.plate, u.full_name, origin.name, origin.geom
       ORDER BY r.scheduled_date, r.route_code
       `,
      [authenticatedUser.tenantId, from ?? null, to ?? null],
    );
    res.status(200).json({
      routes: result.rows,
      date_range: { from: from ?? null, to: to ?? null },
    });
  } catch (error) {
    next(error);
  }
};
