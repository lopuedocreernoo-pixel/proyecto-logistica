ALTER TABLE routes
    DROP CONSTRAINT IF EXISTS routes_occupancy_mode_check;

ALTER TABLE routes
    ADD CONSTRAINT routes_occupancy_mode_check
        CHECK (occupancy_mode IN ('kg', 'pallets', 'volume'));
