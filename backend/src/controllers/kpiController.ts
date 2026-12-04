import type { RequestHandler } from "express";
import pool from "../config/db";

const datePattern = /^\d{4}-\d{2}-\d{2}$/;

function isValidDate(value: unknown): value is string {
  if (typeof value !== "string" || !datePattern.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function toCount(value: string | null | undefined): number {
  return Number(value ?? 0);
}

export const getDashboardKPIs: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  if (!authenticatedUser) {
    res.status(401).json({ error: "Se requiere autenticación." });
    return;
  }
  const from = req.query.from;
  const to = req.query.to;
  if (
    (from !== undefined || to !== undefined) &&
    (!isValidDate(from) || !isValidDate(to) || from > to)
  ) {
    res.status(400).json({
      error: "El filtro requiere fechas válidas en formato AAAA-MM-DD y desde no puede ser posterior a hasta.",
    });
    return;
  }

  const tenantId = authenticatedUser.tenantId;
  try {
    const [routesResult, deliveriesResult, inspectionsResult, resultsChart, failureChart, partialChart, driverChart] =
      await Promise.all([
        pool.query(
          `SELECT COUNT(*)::text AS total_routes,
                  COUNT(*) FILTER (WHERE status = 'planificada')::text AS routes_planned,
                  COUNT(*) FILTER (WHERE status = 'en_curso')::text AS routes_in_progress,
                  COUNT(*) FILTER (WHERE status = 'completada')::text AS routes_completed,
                  COUNT(*) FILTER (WHERE status NOT IN ('completada', 'cancelada'))::text AS routes_open,
                  COUNT(*) FILTER (WHERE status IN ('completada', 'cancelada'))::text AS routes_closed
           FROM routes
           WHERE tenant_id = $1
             AND ($2::date IS NULL OR scheduled_date BETWEEN $2::date AND $3::date)`,
          [tenantId, from ?? null, to ?? null],
        ),
        pool.query(
          `SELECT COUNT(*)::text AS total_remitos,
                  COUNT(*) FILTER (WHERE rem.status = 'entregado')::text AS remitos_entregados,
                  COUNT(*) FILTER (WHERE rem.status = 'rechazado')::text AS remitos_rechazados,
                  COUNT(*) FILTER (WHERE rem.status = 'parcial')::text AS remitos_parciales,
                  COUNT(*) FILTER (
                    WHERE rem.status NOT IN ('entregado', 'rechazado', 'parcial')
                  )::text AS remitos_pendientes,
                  COUNT(*) FILTER (
                    WHERE rem.status IN ('entregado', 'rechazado', 'parcial')
                  )::text AS remitos_procesados,
                  COALESCE(SUM(rem.weight_kg), 0)::text AS total_weight_kg,
                  COALESCE(SUM(rem.volume_m3), 0)::text AS total_volume_m3
           FROM remitos rem
           LEFT JOIN routes r ON r.id = rem.route_id AND r.tenant_id = rem.tenant_id
           WHERE rem.tenant_id = $1
             AND ($2::date IS NULL OR COALESCE(r.scheduled_date, rem.created_at::date)
                  BETWEEN $2::date AND $3::date)`,
          [tenantId, from ?? null, to ?? null],
        ),
        pool.query(
          `SELECT status, COUNT(*)::text AS count
           FROM vehicle_inspections
           WHERE tenant_id = $1
             AND ($2::date IS NULL OR control_date::date BETWEEN $2::date AND $3::date)
           GROUP BY status`,
          [tenantId, from ?? null, to ?? null],
        ),
        pool.query(
          `SELECT rem.status, COUNT(*)::text AS count
           FROM remitos rem
           LEFT JOIN routes r ON r.id = rem.route_id AND r.tenant_id = rem.tenant_id
           WHERE rem.tenant_id = $1
             AND ($2::date IS NULL OR COALESCE(r.scheduled_date, rem.created_at::date)
                  BETWEEN $2::date AND $3::date)
           GROUP BY rem.status
           ORDER BY rem.status`,
          [tenantId, from ?? null, to ?? null],
        ),
        pool.query(
          `WITH latest_events AS (
             SELECT DISTINCT ON (remito_id) remito_id, status,
                    COALESCE(NULLIF(reason_code, ''), NULLIF(failure_reason, ''),
                             NULLIF(custom_reason, ''), 'Sin motivo informado') AS reason
             FROM delivery_events
             WHERE tenant_id = $1
               AND ($2::date IS NULL OR event_timestamp_utc::date BETWEEN $2::date AND $3::date)
             ORDER BY remito_id, event_timestamp_utc DESC, id DESC
           )
           SELECT reason, COUNT(*)::text AS count
           FROM latest_events
           WHERE status = 'rechazado_total'
           GROUP BY reason
           ORDER BY COUNT(*) DESC, reason
           LIMIT 20`,
          [tenantId, from ?? null, to ?? null],
        ),
        pool.query(
          `WITH latest_events AS (
             SELECT DISTINCT ON (remito_id) remito_id, status,
                    COALESCE(NULLIF(reason_code, ''), NULLIF(failure_reason, ''),
                             NULLIF(custom_reason, ''), 'Sin motivo informado') AS reason
             FROM delivery_events
             WHERE tenant_id = $1
               AND ($2::date IS NULL OR event_timestamp_utc::date BETWEEN $2::date AND $3::date)
             ORDER BY remito_id, event_timestamp_utc DESC, id DESC
           )
           SELECT reason, COUNT(*)::text AS count
           FROM latest_events
           WHERE status = 'entrega_parcial'
           GROUP BY reason
           ORDER BY COUNT(*) DESC, reason
           LIMIT 20`,
          [tenantId, from ?? null, to ?? null],
        ),
        pool.query(
          `SELECT COALESCE(u.full_name, 'Sin chofer') AS driver_name,
                  COUNT(rem.id)::text AS total,
                  COUNT(*) FILTER (WHERE rem.status = 'entregado')::text AS delivered,
                  COUNT(*) FILTER (WHERE rem.status = 'parcial')::text AS partial,
                  COUNT(*) FILTER (WHERE rem.status = 'rechazado')::text AS rejected,
                  COUNT(*) FILTER (
                    WHERE rem.status NOT IN ('entregado', 'parcial', 'rechazado')
                  )::text AS pending
           FROM routes r
           LEFT JOIN users u ON u.id = r.driver_id AND u.tenant_id = r.tenant_id
           LEFT JOIN remitos rem ON rem.route_id = r.id AND rem.tenant_id = r.tenant_id
           WHERE r.tenant_id = $1
             AND ($2::date IS NULL OR r.scheduled_date BETWEEN $2::date AND $3::date)
           GROUP BY u.full_name
           ORDER BY COUNT(rem.id) DESC, driver_name
           LIMIT 50`,
          [tenantId, from ?? null, to ?? null],
        ),
      ]);

    const routes = routesResult.rows[0];
    const deliveries = deliveriesResult.rows[0];
    const totalRemitos = toCount(deliveries.total_remitos);
    const delivered = toCount(deliveries.remitos_entregados);
    const processed = toCount(deliveries.remitos_procesados);
    const statusCounts = Object.fromEntries(
      resultsChart.rows.map((row) => [row.status, toCount(row.count)]),
    );
    const dockStatusMap: Record<string, number> = {};
    for (const row of inspectionsResult.rows) {
      dockStatusMap[row.status] = toCount(row.count);
    }

    res.status(200).json({
      success: true,
      timestamp: new Date().toISOString(),
      date_range: { from: from ?? null, to: to ?? null },
      kpis: {
        routes: {
          total: toCount(routes.total_routes),
          planificadas: toCount(routes.routes_planned),
          en_curso: toCount(routes.routes_in_progress),
          completadas: toCount(routes.routes_completed),
          abiertas: toCount(routes.routes_open),
          cerradas: toCount(routes.routes_closed),
        },
        deliveries: {
          total_remitos: totalRemitos,
          entregados: delivered,
          rechazados: toCount(deliveries.remitos_rechazados),
          parciales: toCount(deliveries.remitos_parciales),
          pendientes: toCount(deliveries.remitos_pendientes),
          procesados: processed,
          procesados_porcentaje:
            totalRemitos > 0 ? `${((processed / totalRemitos) * 100).toFixed(2)}%` : "0.00%",
          efectividad_porcentaje:
            totalRemitos > 0 ? `${((delivered / totalRemitos) * 100).toFixed(2)}%` : "0.00%",
          peso_total_transportado_kg: Number(deliveries.total_weight_kg),
          volumen_total_transportado_m3: Number(deliveries.total_volume_m3),
        },
        charts: {
          delivery_results: resultsChart.rows.map((row) => ({
            status: row.status,
            count: toCount(row.count),
          })),
          trip_status: [
            { status: "abiertos", count: toCount(routes.routes_open) },
            { status: "cerrados", count: toCount(routes.routes_closed) },
          ],
          non_delivery_reasons: failureChart.rows.map((row) => ({
            reason: row.reason,
            count: toCount(row.count),
          })),
          partial_delivery_reasons: partialChart.rows.map((row) => ({
            reason: row.reason,
            count: toCount(row.count),
          })),
          driver_performance: driverChart.rows.map((row) => ({
            driver: row.driver_name,
            total: toCount(row.total),
            delivered: toCount(row.delivered),
            partial: toCount(row.partial),
            rejected: toCount(row.rejected),
            pending: toCount(row.pending),
          })),
        },
        dock_and_fleet_status: dockStatusMap,
        delivery_status_counts: statusCounts,
      },
    });
  } catch (error) {
    next(error);
  }
};
