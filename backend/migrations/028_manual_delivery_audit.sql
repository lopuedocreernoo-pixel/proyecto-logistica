ALTER TABLE delivery_events
    ADD COLUMN IF NOT EXISTS recorded_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS administrative_closure_id UUID
        REFERENCES route_administrative_closures(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS delivery_events_administrative_closure_idx
    ON delivery_events (administrative_closure_id)
    WHERE administrative_closure_id IS NOT NULL;
