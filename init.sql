-- Habilitar extensiones
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "postgis";

-- 1. Tabla de Tenants (Empresas clientes)
CREATE TABLE tenants (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    company_name VARCHAR(255) NOT NULL,
    subdomain VARCHAR(100) UNIQUE NOT NULL,
    plan_type VARCHAR(50) DEFAULT 'standard',
    max_monthly_remitos INT NOT NULL DEFAULT 500,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- 2. Tabla de Usuarios
CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
    email VARCHAR(255) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    full_name VARCHAR(255) NOT NULL,
    role VARCHAR(50) NOT NULL,
    roles TEXT[] NOT NULL DEFAULT ARRAY['despachante']::TEXT[],
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS driver_license_expiration_date DATE,
    ADD COLUMN IF NOT EXISTS driver_license_category VARCHAR(20);

-- 3. Tabla de Vehículos
CREATE TABLE vehicles (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
    plate VARCHAR(20) NOT NULL,
    vehicle_type VARCHAR(50),
    carrier_company VARCHAR(255),
    vtv_expiration_date DATE,
    insurance_expiration_date DATE,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE vehicles
    ADD COLUMN IF NOT EXISTS max_weight_kg DECIMAL(10,2),
    ADD COLUMN IF NOT EXISTS max_volume_m3 NUMERIC(10,2) NOT NULL DEFAULT 0;

-- 4. Tabla de Remitos (Carga masiva/manual)
CREATE TABLE remitos (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
    remito_number VARCHAR(100) NOT NULL,
    client_name VARCHAR(255) NOT NULL,
    address TEXT NOT NULL,
    origin_warehouse_id UUID,
    client_id UUID,
    client_warehouse_id UUID,
    location GEOMETRY(Point, 4326),
    weight_kg DECIMAL(10,2),
    volume_m3 DECIMAL(10,2),
    packages_count INTEGER NOT NULL DEFAULT 0 CHECK (packages_count >= 0),
    stop_order INTEGER,
    route_urgent BOOLEAN NOT NULL DEFAULT FALSE,
    status VARCHAR(50) DEFAULT 'pendiente',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- 5. Tabla de Hojas de Ruta
CREATE TABLE routes (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
    route_code VARCHAR(100) NOT NULL,
    vehicle_id UUID REFERENCES vehicles(id),
    driver_id UUID REFERENCES users(id),
    origin_warehouse_id UUID,
    carrier_id UUID,
    scheduled_date DATE NOT NULL,
    scheduled_time TIME,
    carrier_company VARCHAR(255),
    qr_code_token VARCHAR(255) UNIQUE NOT NULL,
    status VARCHAR(50) DEFAULT 'planificada',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE remitos
    ADD COLUMN IF NOT EXISTS route_id UUID REFERENCES routes(id) ON DELETE SET NULL;

-- 6. Inspecciones de vehículos y check-in en depósito
CREATE TABLE vehicle_inspections (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
    vehicle_id UUID REFERENCES vehicles(id) ON DELETE CASCADE,
    route_id UUID REFERENCES routes(id) ON DELETE SET NULL,
    control_date TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    inspector_user_id UUID REFERENCES users(id),
    carrier_company VARCHAR(255),
    plate VARCHAR(20) NOT NULL,
    vtv_expiration_date DATE,
    insurance_expiration_date DATE,
    license_expiration_date DATE,
    is_vtv_valid BOOLEAN NOT NULL,
    status VARCHAR(50) NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- 7. Cabecera de auditoría de carga
CREATE TABLE dispatch_audits (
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

CREATE UNIQUE INDEX IF NOT EXISTS dispatch_audits_route_id_unique
    ON dispatch_audits (route_id)
    WHERE route_id IS NOT NULL;

-- 8. Ítems del checklist de auditoría
CREATE TABLE dispatch_audit_items (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    dispatch_audit_id UUID REFERENCES dispatch_audits(id) ON DELETE CASCADE,
    item_key VARCHAR(100) NOT NULL,
    item_description TEXT NOT NULL,
    first_control_status VARCHAR(20),
    second_control_status VARCHAR(20),
    is_mandatory BOOLEAN DEFAULT TRUE
);

-- 9. Clientes y habilitación para el portal
CREATE TABLE IF NOT EXISTS clients (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
    client_name VARCHAR(255) NOT NULL,
    tax_id VARCHAR(50),
    is_portal_enabled BOOLEAN DEFAULT TRUE,
    blocked_reason TEXT,
    receiving_start TIME,
    receiving_end TIME,
    receives_in_transit BOOLEAN NOT NULL DEFAULT TRUE,
    dispatch_control_mode VARCHAR(20) NOT NULL DEFAULT 'control_unico'
        CHECK (dispatch_control_mode IN ('control_unico', 'doble_control')),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE tenant_warehouses (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    address TEXT NOT NULL,
    geom GEOMETRY(Point, 4326),
    receiving_start TIME,
    receiving_end TIME,
    receives_in_transit BOOLEAN,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE carrier_companies (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    is_own_fleet BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE drivers (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    carrier_id UUID REFERENCES carrier_companies(id) ON DELETE SET NULL,
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    name VARCHAR(255) NOT NULL,
    license_number VARCHAR(50) NOT NULL,
    license_expiration DATE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX drivers_user_id_unique
    ON drivers (user_id)
    WHERE user_id IS NOT NULL;

CREATE TABLE client_warehouses (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    branch_name VARCHAR(255) NOT NULL,
    address TEXT NOT NULL,
    geom GEOMETRY(Point, 4326),
    receiving_start TIME,
    receiving_end TIME,
    receives_in_transit BOOLEAN,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE tenant_control_definitions (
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

CREATE TABLE vehicle_inspection_items (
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

-- 10. Eventos de entrega y rendición
CREATE TABLE IF NOT EXISTS delivery_events (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
    route_id UUID REFERENCES routes(id) ON DELETE CASCADE,
    remito_id UUID REFERENCES remitos(id) ON DELETE CASCADE,
    driver_user_id UUID REFERENCES users(id),
    recorded_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    status VARCHAR(50) NOT NULL,
    failure_reason VARCHAR(100),
    notes TEXT,
    signature_url TEXT,
    photo_evidence_url TEXT,
    reason_code VARCHAR(150),
    custom_reason TEXT,
    pdf_report_url TEXT,
    latitude DECIMAL(10,8),
    longitude DECIMAL(11,8),
    event_timestamp_utc TIMESTAMP WITH TIME ZONE NOT NULL,
    synced_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS route_operational_incidents (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    route_id UUID NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
    remito_id UUID REFERENCES remitos(id) ON DELETE SET NULL,
    incident_type VARCHAR(40) NOT NULL CHECK (
        incident_type IN (
            'mechanical_failure',
            'tire_failure',
            'traffic_accident',
            'access_problem',
            'other'
        )
    ),
    details TEXT NOT NULL CHECK (length(btrim(details)) > 0),
    reported_by UUID NOT NULL REFERENCES users(id),
    reported_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    impact_delay_minutes INTEGER NOT NULL DEFAULT 0 CHECK (impact_delay_minutes >= 0),
    delivery_point_cancelled BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS route_status_events (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    route_id UUID NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
    from_status VARCHAR(30),
    to_status VARCHAR(30) NOT NULL,
    event_type VARCHAR(40) NOT NULL DEFAULT 'status_change',
    changed_by UUID REFERENCES users(id) ON DELETE SET NULL,
    reason TEXT,
    changed_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 11. Solicitudes de logística inversa
CREATE TABLE IF NOT EXISTS reverse_logistics_requests (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
    route_id UUID REFERENCES routes(id) ON DELETE CASCADE,
    driver_user_id UUID REFERENCES users(id),
    client_name VARCHAR(255) NOT NULL,
    item_description TEXT NOT NULL,
    requested_quantity INT NOT NULL,
    actual_quantity INT DEFAULT 0,
    approval_status VARCHAR(50) DEFAULT 'pendiente_aprobacion',
    was_collected BOOLEAN,
    photo_evidence_url TEXT,
    remito_id UUID,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE vehicles
    ADD COLUMN IF NOT EXISTS carrier_id UUID REFERENCES carrier_companies(id) ON DELETE SET NULL;

ALTER TABLE remitos
    ADD CONSTRAINT remitos_origin_warehouse_id_fkey
        FOREIGN KEY (origin_warehouse_id) REFERENCES tenant_warehouses(id),
    ADD CONSTRAINT remitos_client_id_fkey
        FOREIGN KEY (client_id) REFERENCES clients(id),
    ADD CONSTRAINT remitos_client_warehouse_id_fkey
        FOREIGN KEY (client_warehouse_id) REFERENCES client_warehouses(id);

ALTER TABLE routes
    ADD CONSTRAINT routes_origin_warehouse_id_fkey
        FOREIGN KEY (origin_warehouse_id) REFERENCES tenant_warehouses(id),
    ADD CONSTRAINT routes_carrier_id_fkey
        FOREIGN KEY (carrier_id) REFERENCES carrier_companies(id);

ALTER TABLE reverse_logistics_requests
    ADD CONSTRAINT reverse_logistics_requests_remito_id_fkey
        FOREIGN KEY (remito_id) REFERENCES remitos(id) ON DELETE SET NULL;

ALTER TABLE dispatch_audits
    ADD CONSTRAINT dispatch_audits_different_operators
    CHECK (
        second_control_user_id IS NULL
        OR (
            first_control_user_id IS NOT NULL
            AND first_control_user_id <> second_control_user_id
        )
    );
