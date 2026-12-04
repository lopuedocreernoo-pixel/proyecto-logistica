CREATE TABLE IF NOT EXISTS remito_limit_alerts (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    period_start DATE NOT NULL,
    monthly_limit INTEGER NOT NULL CHECK (monthly_limit > 0),
    remitos_count INTEGER NOT NULL CHECK (remitos_count > monthly_limit),
    status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'sent')),
    attempt_count INTEGER NOT NULL DEFAULT 0,
    last_attempt_at TIMESTAMP WITH TIME ZONE,
    sent_at TIMESTAMP WITH TIME ZONE,
    last_error TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (tenant_id, period_start)
);

CREATE INDEX IF NOT EXISTS remito_limit_alerts_pending_idx
    ON remito_limit_alerts (created_at)
    WHERE status = 'pending';
