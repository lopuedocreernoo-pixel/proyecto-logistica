ALTER TABLE vehicles
    ADD COLUMN IF NOT EXISTS default_driver_id UUID REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS vehicles_default_driver_id_idx
    ON vehicles (default_driver_id)
    WHERE default_driver_id IS NOT NULL;
