ALTER TABLE clients
    ADD COLUMN IF NOT EXISTS receiving_start_2 TIME,
    ADD COLUMN IF NOT EXISTS receiving_end_2 TIME;

ALTER TABLE client_warehouses
    ADD COLUMN IF NOT EXISTS receiving_start_2 TIME,
    ADD COLUMN IF NOT EXISTS receiving_end_2 TIME;

ALTER TABLE tenant_control_definitions
    DROP CONSTRAINT IF EXISTS tenant_control_definitions_category_check;

ALTER TABLE tenant_control_definitions
    ADD CONSTRAINT tenant_control_definitions_category_check
        CHECK (category IN ('vehicle', 'cargo', 'dock'));
