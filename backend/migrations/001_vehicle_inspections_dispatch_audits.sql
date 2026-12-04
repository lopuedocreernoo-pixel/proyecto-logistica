CREATE TABLE IF NOT EXISTS vehicle_inspections (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
    vehicle_id UUID REFERENCES vehicles(id) ON DELETE CASCADE,
    control_date TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    inspector_user_id UUID REFERENCES users(id),
    carrier_company VARCHAR(255),
    plate VARCHAR(20) NOT NULL,
    vtv_expiration_date DATE,
    is_vtv_valid BOOLEAN NOT NULL,
    status VARCHAR(50) NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS dispatch_audits (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
    route_id UUID REFERENCES routes(id) ON DELETE CASCADE,
    audit_mode VARCHAR(50) NOT NULL,
    first_control_user_id UUID REFERENCES users(id),
    first_control_completed_at TIMESTAMP,
    second_control_user_id UUID REFERENCES users(id),
    second_control_completed_at TIMESTAMP,
    status VARCHAR(50) DEFAULT 'en_preparacion',
    observations TEXT,
    pdf_report_url VARCHAR(255),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS dispatch_audit_items (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    dispatch_audit_id UUID REFERENCES dispatch_audits(id) ON DELETE CASCADE,
    item_key VARCHAR(100) NOT NULL,
    item_description TEXT NOT NULL,
    first_control_status VARCHAR(20),
    second_control_status VARCHAR(20),
    is_mandatory BOOLEAN DEFAULT TRUE
);
