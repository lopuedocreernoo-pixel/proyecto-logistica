UPDATE routes route
SET status = 'en_curso'
WHERE route.status = 'planificada'
  AND EXISTS (
      SELECT 1
      FROM dispatch_audits audit
      WHERE audit.tenant_id = route.tenant_id
        AND audit.route_id = route.id
        AND audit.status = 'aprobado'
  )
  AND NOT EXISTS (
      SELECT 1
      FROM dock_nonconformity_reports report
      WHERE report.tenant_id = route.tenant_id
        AND report.route_id = route.id
        AND report.id = (
            SELECT latest.id
            FROM dock_nonconformity_reports latest
            WHERE latest.tenant_id = route.tenant_id
              AND latest.route_id = route.id
            ORDER BY latest.created_at DESC, latest.id DESC
            LIMIT 1
        )
        AND (
            (
                report.vehicle_id = route.vehicle_id
                AND (NOT report.vtv_valid OR NOT report.insurance_valid)
            )
            OR (
                report.driver_user_id = route.driver_id
                AND NOT report.license_valid
            )
        )
  );
