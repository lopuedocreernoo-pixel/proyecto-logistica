ALTER TABLE tenants
    ADD COLUMN IF NOT EXISTS max_monthly_remitos INTEGER NOT NULL DEFAULT 500;

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS roles TEXT[] NOT NULL DEFAULT ARRAY['despachante']::TEXT[],
    ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;

UPDATE users
SET roles = ARRAY[role]::TEXT[]
WHERE roles = ARRAY['despachante']::TEXT[]
  AND role <> 'despachante';

CREATE TABLE IF NOT EXISTS tenant_warehouses (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    address TEXT NOT NULL,
    geom GEOMETRY(Point, 4326),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS carrier_companies (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    is_own_fleet BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS drivers (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    carrier_id UUID REFERENCES carrier_companies(id) ON DELETE SET NULL,
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    name VARCHAR(255) NOT NULL,
    license_number VARCHAR(50) NOT NULL,
    license_expiration DATE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS drivers_user_id_unique
    ON drivers (user_id)
    WHERE user_id IS NOT NULL;

ALTER TABLE vehicles
    ADD COLUMN IF NOT EXISTS carrier_id UUID REFERENCES carrier_companies(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS max_volume_m3 NUMERIC(10, 2) NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS client_warehouses (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    branch_name VARCHAR(255) NOT NULL,
    address TEXT NOT NULL,
    geom GEOMETRY(Point, 4326),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE remitos
    ADD COLUMN IF NOT EXISTS origin_warehouse_id UUID REFERENCES tenant_warehouses(id),
    ADD COLUMN IF NOT EXISTS client_id UUID REFERENCES clients(id),
    ADD COLUMN IF NOT EXISTS client_warehouse_id UUID REFERENCES client_warehouses(id);

ALTER TABLE routes
    ADD COLUMN IF NOT EXISTS origin_warehouse_id UUID REFERENCES tenant_warehouses(id),
    ADD COLUMN IF NOT EXISTS carrier_id UUID REFERENCES carrier_companies(id);

UPDATE routes
SET scheduled_date = COALESCE(created_at::date, CURRENT_DATE)
WHERE scheduled_date IS NULL;

ALTER TABLE routes
    ALTER COLUMN scheduled_date SET NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'dispatch_audits_different_operators'
          AND conrelid = 'dispatch_audits'::regclass
    ) THEN
        ALTER TABLE dispatch_audits
            ADD CONSTRAINT dispatch_audits_different_operators
            CHECK (
                second_control_user_id IS NULL
                OR (
                    first_control_user_id IS NOT NULL
                    AND first_control_user_id <> second_control_user_id
                )
            ) NOT VALID;
    END IF;
END;
$$;

ALTER TABLE dispatch_audits
    VALIDATE CONSTRAINT dispatch_audits_different_operators;

ALTER TABLE delivery_events
    ADD COLUMN IF NOT EXISTS reason_code VARCHAR(150),
    ADD COLUMN IF NOT EXISTS custom_reason TEXT,
    ADD COLUMN IF NOT EXISTS pdf_report_url TEXT;

ALTER TABLE reverse_logistics_requests
    ADD COLUMN IF NOT EXISTS remito_id UUID REFERENCES remitos(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS tenant_warehouses_tenant_id_idx
    ON tenant_warehouses (tenant_id);
CREATE INDEX IF NOT EXISTS carrier_companies_tenant_id_idx
    ON carrier_companies (tenant_id);
CREATE INDEX IF NOT EXISTS drivers_tenant_id_idx
    ON drivers (tenant_id);
CREATE INDEX IF NOT EXISTS client_warehouses_client_id_idx
    ON client_warehouses (client_id);
