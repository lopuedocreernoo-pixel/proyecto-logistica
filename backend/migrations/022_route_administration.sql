CREATE TABLE IF NOT EXISTS route_administrative_closures (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    route_id UUID NOT NULL UNIQUE REFERENCES routes(id) ON DELETE CASCADE,
    closed_by UUID NOT NULL REFERENCES users(id),
    reason TEXT NOT NULL,
    closed_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS route_closure_attachments (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    closure_id UUID NOT NULL REFERENCES route_administrative_closures(id) ON DELETE CASCADE,
    original_filename VARCHAR(255) NOT NULL,
    stored_filename VARCHAR(100) NOT NULL UNIQUE,
    content_type VARCHAR(100) NOT NULL
        CHECK (content_type IN ('application/pdf', 'image/jpeg', 'image/png')),
    file_size INTEGER NOT NULL CHECK (file_size > 0),
    uploaded_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS route_administrative_closures_tenant_route_idx
    ON route_administrative_closures (tenant_id, route_id);

CREATE INDEX IF NOT EXISTS route_closure_attachments_closure_idx
    ON route_closure_attachments (closure_id);
