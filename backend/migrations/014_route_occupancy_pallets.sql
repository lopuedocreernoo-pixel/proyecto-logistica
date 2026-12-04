ALTER TABLE remitos
    ADD COLUMN IF NOT EXISTS pallets_count INTEGER NOT NULL DEFAULT 0
        CHECK (pallets_count >= 0);

ALTER TABLE routes
    ADD COLUMN IF NOT EXISTS occupancy_mode VARCHAR(20) NOT NULL DEFAULT 'volume';

ALTER TABLE routes
    DROP CONSTRAINT IF EXISTS routes_occupancy_mode_check;

ALTER TABLE routes
    ADD CONSTRAINT routes_occupancy_mode_check
        CHECK (occupancy_mode IN ('kg', 'pallets', 'volume'));

CREATE TABLE IF NOT EXISTS tenant_vehicle_type_capacities (
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    vehicle_type_key TEXT NOT NULL,
    vehicle_type VARCHAR(120) NOT NULL,
    max_pallets INTEGER NOT NULL DEFAULT 0 CHECK (max_pallets >= 0),
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (tenant_id, vehicle_type_key),
    CHECK (length(btrim(vehicle_type)) > 0)
);

INSERT INTO tenant_vehicle_type_capacities
    (tenant_id, vehicle_type_key, vehicle_type, max_pallets)
SELECT DISTINCT tenant_id, lower(btrim(vehicle_type)), btrim(vehicle_type), 0
FROM vehicles
WHERE vehicle_type IS NOT NULL
  AND length(btrim(vehicle_type)) > 0
ON CONFLICT (tenant_id, vehicle_type_key) DO NOTHING;
