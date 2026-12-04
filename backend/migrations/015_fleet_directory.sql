ALTER TABLE drivers
    ADD COLUMN IF NOT EXISTS dni VARCHAR(20),
    ADD COLUMN IF NOT EXISTS phone VARCHAR(30);

ALTER TABLE drivers
    ALTER COLUMN license_number DROP NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS drivers_tenant_dni_unique
    ON drivers (tenant_id, dni)
    WHERE dni IS NOT NULL;
