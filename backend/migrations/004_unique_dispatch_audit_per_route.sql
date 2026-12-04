CREATE INDEX IF NOT EXISTS dispatch_audits_route_id_idx
    ON dispatch_audits (route_id)
    WHERE route_id IS NOT NULL;
