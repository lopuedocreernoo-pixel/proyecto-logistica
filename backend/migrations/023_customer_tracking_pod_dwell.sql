ALTER TABLE clients
    ADD COLUMN IF NOT EXISTS notification_phone VARCHAR(32),
    ADD COLUMN IF NOT EXISTS notification_channel VARCHAR(10) NOT NULL DEFAULT 'whatsapp',
    ADD COLUMN IF NOT EXISTS notification_opt_in BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS notification_consent_at TIMESTAMP WITH TIME ZONE;

ALTER TABLE clients
    DROP CONSTRAINT IF EXISTS clients_notification_channel_check;

ALTER TABLE clients
    ADD CONSTRAINT clients_notification_channel_check
        CHECK (notification_channel IN ('whatsapp', 'sms'));

CREATE TABLE IF NOT EXISTS client_portal_accounts (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    email VARCHAR(255) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (client_id),
    UNIQUE (tenant_id, email)
);

CREATE UNIQUE INDEX IF NOT EXISTS client_portal_accounts_email_lower_idx
    ON client_portal_accounts (lower(email));

CREATE TABLE IF NOT EXISTS route_tracking_links (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    route_id UUID NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
    client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    token_hash CHAR(64) NOT NULL UNIQUE,
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (route_id, client_id)
);

CREATE TABLE IF NOT EXISTS route_live_positions (
    route_id UUID PRIMARY KEY REFERENCES routes(id) ON DELETE CASCADE,
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    driver_user_id UUID NOT NULL REFERENCES users(id),
    position GEOGRAPHY(Point, 4326) NOT NULL,
    latitude NUMERIC(10, 7) NOT NULL CHECK (latitude BETWEEN -90 AND 90),
    longitude NUMERIC(10, 7) NOT NULL CHECK (longitude BETWEEN -180 AND 180),
    accuracy_m NUMERIC(8, 2) NOT NULL CHECK (accuracy_m >= 0),
    captured_at TIMESTAMP WITH TIME ZONE NOT NULL,
    received_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS route_live_positions_tenant_received_idx
    ON route_live_positions (tenant_id, received_at DESC);

CREATE TABLE IF NOT EXISTS driver_route_tracking_consents (
    route_id UUID NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    driver_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    accepted_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    revoked_at TIMESTAMP WITH TIME ZONE,
    PRIMARY KEY (route_id, driver_user_id)
);

CREATE TABLE IF NOT EXISTS route_stop_visits (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    route_id UUID NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
    stop_key TEXT NOT NULL,
    client_id UUID REFERENCES clients(id) ON DELETE SET NULL,
    client_warehouse_id UUID REFERENCES client_warehouses(id) ON DELETE SET NULL,
    stop_order INTEGER,
    arrival_at TIMESTAMP WITH TIME ZONE NOT NULL,
    arrival_latitude NUMERIC(10, 7) NOT NULL,
    arrival_longitude NUMERIC(10, 7) NOT NULL,
    departed_at TIMESTAMP WITH TIME ZONE,
    departure_latitude NUMERIC(10, 7),
    departure_longitude NUMERIC(10, 7),
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (route_id, stop_key)
);

CREATE INDEX IF NOT EXISTS route_stop_visits_tenant_arrival_idx
    ON route_stop_visits (tenant_id, arrival_at DESC);

CREATE TABLE IF NOT EXISTS customer_notification_outbox (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    route_id UUID NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
    client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    notification_type VARCHAR(30) NOT NULL
        CHECK (notification_type IN ('route_started', 'next_stop')),
    stop_key TEXT NOT NULL DEFAULT '',
    channel VARCHAR(10) NOT NULL CHECK (channel IN ('whatsapp', 'sms')),
    recipient VARCHAR(32) NOT NULL,
    payload JSONB NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'processing', 'sent', 'expired')),
    attempt_count INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    lease_expires_at TIMESTAMP WITH TIME ZONE,
    last_attempt_at TIMESTAMP WITH TIME ZONE,
    sent_at TIMESTAMP WITH TIME ZONE,
    provider_message_id VARCHAR(255),
    last_error TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE customer_notification_outbox
    DROP CONSTRAINT IF EXISTS customer_notification_outbox_status_check;

ALTER TABLE customer_notification_outbox
    ADD CONSTRAINT customer_notification_outbox_status_check
        CHECK (status IN ('pending', 'processing', 'sent', 'expired'));

CREATE UNIQUE INDEX IF NOT EXISTS customer_notification_outbox_unique_idx
    ON customer_notification_outbox
       (route_id, client_id, notification_type, stop_key);

CREATE INDEX IF NOT EXISTS customer_notification_outbox_pending_idx
    ON customer_notification_outbox (next_attempt_at, created_at)
    WHERE status IN ('pending', 'processing');
