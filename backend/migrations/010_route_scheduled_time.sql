ALTER TABLE routes
    ADD COLUMN IF NOT EXISTS scheduled_time TIME;
