CREATE TABLE IF NOT EXISTS delivery_events (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
    route_id UUID REFERENCES routes(id) ON DELETE CASCADE,
    remito_id UUID REFERENCES remitos(id) ON DELETE CASCADE,
    driver_user_id UUID REFERENCES users(id),
    status VARCHAR(50) NOT NULL,
    failure_reason VARCHAR(100),
    notes TEXT,
    signature_url TEXT,
    photo_evidence_url TEXT,
    latitude DECIMAL(10,8),
    longitude DECIMAL(11,8),
    event_timestamp_utc TIMESTAMP WITH TIME ZONE NOT NULL,
    synced_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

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
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
