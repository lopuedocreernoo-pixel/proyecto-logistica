ALTER TABLE vehicle_inspections
    ADD COLUMN IF NOT EXISTS insurance_expiration_date DATE,
    ADD COLUMN IF NOT EXISTS license_expiration_date DATE;
