ALTER TABLE users
    ADD COLUMN IF NOT EXISTS driver_license_expiration_date DATE,
    ADD COLUMN IF NOT EXISTS driver_license_category VARCHAR(20);

CREATE TABLE IF NOT EXISTS clients (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
    client_name VARCHAR(255) NOT NULL,
    tax_id VARCHAR(50),
    is_portal_enabled BOOLEAN DEFAULT TRUE,
    blocked_reason TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
