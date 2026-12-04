ALTER TABLE dock_nonconformity_reports
    ADD COLUMN IF NOT EXISTS carrier_id UUID REFERENCES carrier_companies(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS carrier_company VARCHAR(255);

UPDATE dock_nonconformity_reports report
SET carrier_id = vehicle.carrier_id,
    carrier_company = COALESCE(carrier.name, vehicle.carrier_company)
FROM vehicles vehicle
LEFT JOIN carrier_companies carrier
  ON carrier.id = vehicle.carrier_id
 AND carrier.tenant_id = vehicle.tenant_id
WHERE report.vehicle_id = vehicle.id
  AND report.tenant_id = vehicle.tenant_id
  AND report.carrier_company IS NULL;
