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

CREATE INDEX IF NOT EXISTS route_operational_incidents_route_time_idx
    ON route_operational_incidents (tenant_id, route_id, reported_at DESC);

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

ALTER TABLE route_status_events
    ADD COLUMN IF NOT EXISTS event_type VARCHAR(40) NOT NULL DEFAULT 'status_change';

CREATE INDEX IF NOT EXISTS route_status_events_route_time_idx
    ON route_status_events (tenant_id, route_id, changed_at DESC);

INSERT INTO route_status_events (tenant_id, route_id, from_status, to_status, changed_at)
SELECT route.tenant_id, route.id, NULL, route.status, route.created_at
FROM routes route
WHERE NOT EXISTS (
    SELECT 1
    FROM route_status_events event
    WHERE event.tenant_id = route.tenant_id AND event.route_id = route.id
);
