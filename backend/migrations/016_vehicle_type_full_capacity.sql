ALTER TABLE tenant_vehicle_type_capacities
    ADD COLUMN IF NOT EXISTS max_weight_kg NUMERIC(10, 2) NOT NULL DEFAULT 0
        CHECK (max_weight_kg >= 0),
    ADD COLUMN IF NOT EXISTS max_volume_m3 NUMERIC(10, 2) NOT NULL DEFAULT 0
        CHECK (max_volume_m3 >= 0),
    ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;

UPDATE tenant_vehicle_type_capacities type_capacity
SET max_weight_kg = CASE
        WHEN type_capacity.max_weight_kg = 0
          THEN COALESCE(vehicle_capacity.max_weight_kg, 0)
        ELSE type_capacity.max_weight_kg
    END,
    max_volume_m3 = CASE
        WHEN type_capacity.max_volume_m3 = 0
          THEN COALESCE(vehicle_capacity.max_volume_m3, 0)
        ELSE type_capacity.max_volume_m3
    END
FROM (
    SELECT tenant_id,
           lower(btrim(vehicle_type)) AS vehicle_type_key,
           MAX(max_weight_kg) AS max_weight_kg,
           MAX(max_volume_m3) AS max_volume_m3
    FROM vehicles
    WHERE vehicle_type IS NOT NULL
      AND length(btrim(vehicle_type)) > 0
    GROUP BY tenant_id, lower(btrim(vehicle_type))
) vehicle_capacity
WHERE type_capacity.tenant_id = vehicle_capacity.tenant_id
  AND type_capacity.vehicle_type_key = vehicle_capacity.vehicle_type_key
  AND (type_capacity.max_weight_kg = 0 OR type_capacity.max_volume_m3 = 0);
