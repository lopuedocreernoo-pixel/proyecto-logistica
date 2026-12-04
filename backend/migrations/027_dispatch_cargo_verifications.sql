CREATE TABLE IF NOT EXISTS dispatch_audit_cargo_verifications (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    dispatch_audit_id UUID NOT NULL
        REFERENCES dispatch_audits(id) ON DELETE CASCADE,
    stage VARCHAR(10) NOT NULL CHECK (stage IN ('first', 'second')),
    operator_user_id UUID NOT NULL REFERENCES users(id),
    remito_snapshot JSONB NOT NULL
        CHECK (jsonb_typeof(remito_snapshot) = 'array'
               AND jsonb_array_length(remito_snapshot) > 0),
    load_condition_ok BOOLEAN NOT NULL CHECK (load_condition_ok = TRUE),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (dispatch_audit_id, stage)
);
