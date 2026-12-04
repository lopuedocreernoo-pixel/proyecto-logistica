ALTER TABLE vehicles
    ALTER COLUMN vehicle_type TYPE VARCHAR(120);

CREATE UNIQUE INDEX IF NOT EXISTS vehicles_tenant_normalized_plate_unique
    ON vehicles (tenant_id, upper(btrim(plate)));
