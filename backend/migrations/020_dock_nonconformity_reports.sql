ALTER TABLE vehicle_inspections
    ADD COLUMN IF NOT EXISTS is_insurance_valid BOOLEAN,
    ADD COLUMN IF NOT EXISTS is_license_valid BOOLEAN;

CREATE TABLE IF NOT EXISTS dock_nonconformity_reports (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    route_id UUID NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
    vehicle_id UUID REFERENCES vehicles(id) ON DELETE SET NULL,
    driver_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    plate VARCHAR(20) NOT NULL,
    driver_name VARCHAR(255) NOT NULL,
    vtv_valid BOOLEAN NOT NULL,
    insurance_valid BOOLEAN NOT NULL,
    license_valid BOOLEAN NOT NULL,
    comments TEXT NOT NULL CHECK (length(btrim(comments)) > 0),
    created_by UUID NOT NULL REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (NOT vtv_valid OR NOT insurance_valid OR NOT license_valid)
);

CREATE INDEX IF NOT EXISTS dock_nonconformity_reports_route_idx
    ON dock_nonconformity_reports (tenant_id, route_id, created_at DESC);
