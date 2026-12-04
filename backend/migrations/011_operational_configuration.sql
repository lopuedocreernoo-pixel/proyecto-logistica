ALTER TABLE clients
    ADD COLUMN IF NOT EXISTS receiving_start TIME,
    ADD COLUMN IF NOT EXISTS receiving_end TIME,
    ADD COLUMN IF NOT EXISTS receives_in_transit BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS dispatch_control_mode VARCHAR(20) NOT NULL DEFAULT 'control_unico'
        CHECK (dispatch_control_mode IN ('control_unico', 'doble_control'));

ALTER TABLE client_warehouses
    ADD COLUMN IF NOT EXISTS receiving_start TIME,
    ADD COLUMN IF NOT EXISTS receiving_end TIME,
    ADD COLUMN IF NOT EXISTS receives_in_transit BOOLEAN;

ALTER TABLE remitos
    ADD COLUMN IF NOT EXISTS stop_order INTEGER,
    ADD COLUMN IF NOT EXISTS route_urgent BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS packages_count INTEGER NOT NULL DEFAULT 0
        CHECK (packages_count >= 0);

CREATE TABLE IF NOT EXISTS tenant_control_definitions (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    category VARCHAR(20) NOT NULL CHECK (category IN ('vehicle', 'cargo')),
    control_key VARCHAR(100) NOT NULL,
    label VARCHAR(255) NOT NULL,
    value_type VARCHAR(20) NOT NULL
        CHECK (value_type IN ('boolean', 'text', 'date')),
    is_required BOOLEAN NOT NULL DEFAULT TRUE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (tenant_id, category, control_key)
);

CREATE INDEX IF NOT EXISTS tenant_control_definitions_active_idx
    ON tenant_control_definitions (tenant_id, category, sort_order)
    WHERE is_active = TRUE;

CREATE TABLE IF NOT EXISTS vehicle_inspection_items (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    inspection_id UUID NOT NULL REFERENCES vehicle_inspections(id) ON DELETE CASCADE,
    control_definition_id UUID NOT NULL
        REFERENCES tenant_control_definitions(id) ON DELETE RESTRICT,
    value TEXT NOT NULL,
    is_compliant BOOLEAN,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (inspection_id, control_definition_id)
);

ALTER TABLE dispatch_audit_items
    ADD COLUMN IF NOT EXISTS control_definition_id UUID
        REFERENCES tenant_control_definitions(id) ON DELETE RESTRICT,
    ADD COLUMN IF NOT EXISTS first_control_value TEXT,
    ADD COLUMN IF NOT EXISTS second_control_value TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS dispatch_audit_items_definition_unique
    ON dispatch_audit_items (dispatch_audit_id, control_definition_id)
    WHERE control_definition_id IS NOT NULL;
