ALTER TABLE vehicle_inspections
    ADD COLUMN IF NOT EXISTS route_id UUID REFERENCES routes(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS vehicle_inspections_route_date_idx
    ON vehicle_inspections (tenant_id, route_id, control_date DESC);

WITH unambiguous_route_matches AS (
    SELECT inspection.id AS inspection_id, (ARRAY_AGG(route.id))[1] AS route_id
    FROM vehicle_inspections inspection
    JOIN routes route
      ON route.tenant_id = inspection.tenant_id
     AND route.vehicle_id = inspection.vehicle_id
     AND route.scheduled_date = inspection.control_date::date
    WHERE inspection.route_id IS NULL
    GROUP BY inspection.id
    HAVING COUNT(route.id) = 1
)
UPDATE vehicle_inspections inspection
SET route_id = matches.route_id
FROM unambiguous_route_matches matches
WHERE inspection.id = matches.inspection_id;
