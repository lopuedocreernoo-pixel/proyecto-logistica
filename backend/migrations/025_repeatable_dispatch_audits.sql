DROP INDEX IF EXISTS dispatch_audits_route_id_unique;

CREATE INDEX IF NOT EXISTS dispatch_audits_route_idx
    ON dispatch_audits (tenant_id, route_id, created_at DESC);
