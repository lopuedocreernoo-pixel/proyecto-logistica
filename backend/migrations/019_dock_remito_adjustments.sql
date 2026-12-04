CREATE TABLE IF NOT EXISTS dock_remito_adjustments (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    route_id UUID NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
    remito_id UUID NOT NULL REFERENCES remitos(id) ON DELETE CASCADE,
    adjustment_mode VARCHAR(20) NOT NULL
        CHECK (adjustment_mode IN ('control_unico', 'doble_control')),
    original_values JSONB NOT NULL,
    proposed_values JSONB NOT NULL,
    reason TEXT NOT NULL CHECK (length(btrim(reason)) > 0),
    status VARCHAR(20) NOT NULL
        CHECK (status IN ('applied', 'pending', 'approved')),
    requested_by UUID NOT NULL REFERENCES users(id),
    requested_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    confirmed_by UUID REFERENCES users(id),
    confirmed_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS dock_remito_adjustments_one_pending_idx
    ON dock_remito_adjustments (remito_id)
    WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS dock_remito_adjustments_route_idx
    ON dock_remito_adjustments (tenant_id, route_id, requested_at DESC);
