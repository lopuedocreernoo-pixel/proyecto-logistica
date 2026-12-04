import "dotenv/config";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import pool from "../src/config/db";
import { applyMigrations } from "../src/services/migrations";

const tenantId = "70000000-0000-4000-8000-000000000001";
const password = "PruebaManual2026!";
const ids = {
  admin: "70000000-0000-4000-8000-000000000011",
  operatorOne: "70000000-0000-4000-8000-000000000012",
  operatorTwo: "70000000-0000-4000-8000-000000000013",
  driverOne: "70000000-0000-4000-8000-000000000014",
  driverTwo: "70000000-0000-4000-8000-000000000015",
  carrier: "70000000-0000-4000-8000-000000000021",
  ownCarrier: "70000000-0000-4000-8000-000000000022",
  warehouse: "70000000-0000-4000-8000-000000000031",
  clientSingle: "70000000-0000-4000-8000-000000000041",
  clientDouble: "70000000-0000-4000-8000-000000000042",
  branchSingleOne: "70000000-0000-4000-8000-000000000051",
  branchSingleTwo: "70000000-0000-4000-8000-000000000052",
  branchDouble: "70000000-0000-4000-8000-000000000053",
  vehicleOne: "70000000-0000-4000-8000-000000000061",
  vehicleTwo: "70000000-0000-4000-8000-000000000062",
  routeSingle: "70000000-0000-4000-8000-000000000071",
  routeDouble: "70000000-0000-4000-8000-000000000072",
  routeTomorrow: "70000000-0000-4000-8000-000000000073",
  routeClosed: "70000000-0000-4000-8000-000000000074",
  remitoSingleOne: "70000000-0000-4000-8000-000000000101",
  remitoSingleTwo: "70000000-0000-4000-8000-000000000102",
  remitoDouble: "70000000-0000-4000-8000-000000000103",
  remitoTomorrow: "70000000-0000-4000-8000-000000000104",
  remitoDelivered: "70000000-0000-4000-8000-000000000105",
  remitoPartial: "70000000-0000-4000-8000-000000000106",
  remitoRejected: "70000000-0000-4000-8000-000000000107",
  remitoPendingOne: "70000000-0000-4000-8000-000000000108",
  remitoPendingTwo: "70000000-0000-4000-8000-000000000109",
  controlLights: "70000000-0000-4000-8000-000000000201",
  controlTires: "70000000-0000-4000-8000-000000000202",
  controlFireExtinguisher: "70000000-0000-4000-8000-000000000203",
  controlWaybills: "70000000-0000-4000-8000-000000000204",
  controlQuantities: "70000000-0000-4000-8000-000000000205",
} as const;

const users = [
  {
    id: ids.admin,
    email: "admin@prueba-manual.trackflow.local",
    name: "Admin de Prueba Manual",
    role: "admin",
  },
  {
    id: ids.operatorOne,
    email: "control1@prueba-manual.trackflow.local",
    name: "Operador de Control Uno",
    role: "operario_deposito",
  },
  {
    id: ids.operatorTwo,
    email: "control2@prueba-manual.trackflow.local",
    name: "Operador de Control Dos",
    role: "operario_deposito",
  },
  {
    id: ids.driverOne,
    email: "chofer1@prueba-manual.trackflow.local",
    name: "Chofer de Prueba Uno",
    role: "chofer",
  },
  {
    id: ids.driverTwo,
    email: "chofer2@prueba-manual.trackflow.local",
    name: "Chofer de Prueba Dos",
    role: "chofer",
  },
] as const;

async function seedData(): Promise<void> {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error("JWT_SECRET debe estar configurado para emitir los tokens de prueba.");
  }
  const existingTenant = await pool.query<{ id: string }>(
    "SELECT id FROM tenants WHERE subdomain = $1",
    ["prueba-manual-trackflow"],
  );
  if (existingTenant.rows.some((tenant) => tenant.id !== tenantId)) {
    throw new Error(
      "El subdominio de prueba manual ya pertenece a otro tenant; no se modificaron datos.",
    );
  }

  const passwordHash = await bcrypt.hash(password, 10);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO tenants
        (id, company_name, subdomain, plan_type, max_monthly_remitos, is_active)
       VALUES ($1, 'Empresa Ficticia de Prueba', 'prueba-manual-trackflow',
               'pyme_mediana', 1500, TRUE)
       ON CONFLICT (id) DO UPDATE
       SET company_name = EXCLUDED.company_name,
           subdomain = EXCLUDED.subdomain,
           plan_type = EXCLUDED.plan_type,
           max_monthly_remitos = EXCLUDED.max_monthly_remitos,
           is_active = TRUE`,
      [tenantId],
    );

    for (const user of users) {
      await client.query(
        `INSERT INTO users
          (id, tenant_id, email, password_hash, full_name, role, roles,
           is_active, driver_license_expiration_date, driver_license_category)
         VALUES ($1, $2, $3, $4, $5, $6::varchar, ARRAY[$6::varchar]::TEXT[], TRUE,
                 CASE WHEN $6::varchar = 'chofer' THEN CURRENT_DATE + 730 ELSE NULL END,
                 CASE WHEN $6::varchar = 'chofer' THEN 'C' ELSE NULL END)
         ON CONFLICT (id) DO UPDATE
         SET tenant_id = EXCLUDED.tenant_id,
             email = EXCLUDED.email,
             password_hash = EXCLUDED.password_hash,
             full_name = EXCLUDED.full_name,
             role = EXCLUDED.role,
             roles = EXCLUDED.roles,
             is_active = TRUE,
             driver_license_expiration_date = EXCLUDED.driver_license_expiration_date,
             driver_license_category = EXCLUDED.driver_license_category`,
        [user.id, tenantId, user.email, passwordHash, user.name, user.role],
      );
    }

    await client.query(
      `INSERT INTO carrier_companies (id, tenant_id, name, is_own_fleet)
       VALUES ($1, $2, 'Fletes de Prueba Boreal', FALSE)
       ON CONFLICT (id) DO UPDATE
       SET tenant_id = EXCLUDED.tenant_id, name = EXCLUDED.name,
           is_own_fleet = EXCLUDED.is_own_fleet`,
      [ids.carrier, tenantId],
    );
    await client.query(
      `INSERT INTO carrier_companies (id, tenant_id, name, is_own_fleet)
       VALUES ($1, $2, 'Transporte Propio de Prueba', TRUE)
       ON CONFLICT (id) DO UPDATE
       SET tenant_id = EXCLUDED.tenant_id, name = EXCLUDED.name,
           is_own_fleet = EXCLUDED.is_own_fleet`,
      [ids.ownCarrier, tenantId],
    );
    await client.query(
      `INSERT INTO tenant_warehouses (id, tenant_id, name, address, geom)
       VALUES ($1, $2, 'Depósito de Prueba', 'Av. Mitre 1200, Avellaneda',
               ST_SetSRID(ST_MakePoint(-58.367, -34.662), 4326))
       ON CONFLICT (id) DO UPDATE
       SET tenant_id = EXCLUDED.tenant_id, name = EXCLUDED.name,
           address = EXCLUDED.address, geom = EXCLUDED.geom`,
      [ids.warehouse, tenantId],
    );

    await client.query(
      `INSERT INTO clients
        (id, tenant_id, client_name, tax_id, is_portal_enabled, receiving_start,
         receiving_end, receives_in_transit, dispatch_control_mode)
       VALUES
         ($1, $3, 'Cliente Ficticio Aurora', 'TEST-AURORA',
          TRUE, '08:00', '17:00', TRUE, 'control_unico'),
         ($2, $3, 'Cliente Ficticio Boreal', 'TEST-BOREAL',
          TRUE, '09:00', '16:00', FALSE, 'doble_control')
       ON CONFLICT (id) DO UPDATE
       SET tenant_id = EXCLUDED.tenant_id,
           client_name = EXCLUDED.client_name,
           tax_id = EXCLUDED.tax_id,
           is_portal_enabled = TRUE,
           blocked_reason = NULL,
           receiving_start = EXCLUDED.receiving_start,
           receiving_end = EXCLUDED.receiving_end,
           receives_in_transit = EXCLUDED.receives_in_transit,
           dispatch_control_mode = EXCLUDED.dispatch_control_mode`,
      [ids.clientSingle, ids.clientDouble, tenantId],
    );
    await client.query(
      `INSERT INTO client_warehouses
        (id, client_id, branch_name, address, geom, receiving_start,
         receiving_end, receives_in_transit)
       VALUES
         ($1, $4, 'Sucursal Aurora Centro', 'Av. Belgrano 450, Avellaneda',
          ST_SetSRID(ST_MakePoint(-58.365, -34.661), 4326), '09:00', '13:00', TRUE),
         ($2, $4, 'Sucursal Aurora Interior', 'Ruta 2 Km 45, La Plata',
          ST_SetSRID(ST_MakePoint(-57.950, -34.920), 4326), '08:00', '12:00', FALSE),
         ($3, $5, 'Sucursal Boreal Logística', 'Camino General Belgrano 800, Dock Sud',
          ST_SetSRID(ST_MakePoint(-58.345, -34.655), 4326), '10:00', '15:00', FALSE)
       ON CONFLICT (id) DO UPDATE
       SET client_id = EXCLUDED.client_id,
           branch_name = EXCLUDED.branch_name,
           address = EXCLUDED.address,
           geom = EXCLUDED.geom,
           receiving_start = EXCLUDED.receiving_start,
           receiving_end = EXCLUDED.receiving_end,
           receives_in_transit = EXCLUDED.receives_in_transit`,
      [
        ids.branchSingleOne,
        ids.branchSingleTwo,
        ids.branchDouble,
        ids.clientSingle,
        ids.clientDouble,
      ],
    );

    await client.query(
      `INSERT INTO drivers
        (id, tenant_id, carrier_id, user_id, name, license_number, license_expiration)
       VALUES
         ('70000000-0000-4000-8000-000000000101', $1, $5, $3,
          'Chofer de Prueba Uno', 'TEST-LIC-001', CURRENT_DATE + 730),
         ('70000000-0000-4000-8000-000000000102', $1, $2, $4,
          'Chofer de Prueba Dos', 'TEST-LIC-002', CURRENT_DATE + 730)
       ON CONFLICT (id) DO UPDATE
       SET tenant_id = EXCLUDED.tenant_id,
           carrier_id = EXCLUDED.carrier_id,
           user_id = EXCLUDED.user_id,
           name = EXCLUDED.name,
           license_number = EXCLUDED.license_number,
           license_expiration = EXCLUDED.license_expiration`,
      [tenantId, ids.carrier, ids.driverOne, ids.driverTwo, ids.ownCarrier],
    );
    await client.query(
      `INSERT INTO vehicles
        (id, tenant_id, carrier_id, plate, vehicle_type, carrier_company,
         max_weight_kg, max_volume_m3, vtv_expiration_date,
         insurance_expiration_date, is_active, default_driver_id)
       VALUES
         ($1, $3, $5, 'PRB100', 'Camión', 'Transporte Propio de Prueba',
          12000, 45, CURRENT_DATE + 365, CURRENT_DATE + 365, TRUE, $6),
         ($2, $3, $4, 'PRB200', 'Camión', 'Fletes de Prueba Boreal',
          8000, 30, CURRENT_DATE + 365, CURRENT_DATE + 365, TRUE, $7)
       ON CONFLICT (id) DO UPDATE
       SET tenant_id = EXCLUDED.tenant_id,
           carrier_id = EXCLUDED.carrier_id,
           plate = EXCLUDED.plate,
           vehicle_type = EXCLUDED.vehicle_type,
           carrier_company = EXCLUDED.carrier_company,
           max_weight_kg = EXCLUDED.max_weight_kg,
           max_volume_m3 = EXCLUDED.max_volume_m3,
           vtv_expiration_date = EXCLUDED.vtv_expiration_date,
           insurance_expiration_date = EXCLUDED.insurance_expiration_date,
           is_active = TRUE,
           default_driver_id = EXCLUDED.default_driver_id`,
      [
        ids.vehicleOne,
        ids.vehicleTwo,
        tenantId,
        ids.carrier,
        ids.ownCarrier,
        ids.driverOne,
        ids.driverTwo,
      ],
    );

    await client.query(
      `INSERT INTO routes
        (id, tenant_id, route_code, vehicle_id, driver_id, scheduled_date,
         scheduled_time, origin_warehouse_id, carrier_id, carrier_company,
         qr_code_token, status)
       VALUES
         ($1, $5, 'PRUEBA-UNICO-HOY', $7, $8, CURRENT_DATE, '08:00',
          $9, $10, 'Transporte Propio de Prueba', 'ROUTE-70000000-0000-4000-8000-000000000071',
          'planificada'),
         ($2, $5, 'PRUEBA-DOBLE-HOY', $6, $11, CURRENT_DATE, '08:30',
          $9, $12, 'Fletes de Prueba Boreal', 'ROUTE-70000000-0000-4000-8000-000000000072',
          'planificada'),
         ($3, $5, 'PRUEBA-MANIANA', $7, $8, CURRENT_DATE + 1, '09:00',
          $9, $10, 'Transporte Propio de Prueba', 'ROUTE-70000000-0000-4000-8000-000000000073',
          'planificada'),
         ($4, $5, 'PRUEBA-CERRADA', $6, $11, CURRENT_DATE - 1, '07:30',
          $9, $12, 'Fletes de Prueba Boreal', 'ROUTE-70000000-0000-4000-8000-000000000074',
          'completada')
       ON CONFLICT (id) DO UPDATE
       SET tenant_id = EXCLUDED.tenant_id,
           route_code = EXCLUDED.route_code,
           vehicle_id = EXCLUDED.vehicle_id,
           driver_id = EXCLUDED.driver_id,
           scheduled_date = EXCLUDED.scheduled_date,
           scheduled_time = EXCLUDED.scheduled_time,
           origin_warehouse_id = EXCLUDED.origin_warehouse_id,
           carrier_id = EXCLUDED.carrier_id,
           carrier_company = EXCLUDED.carrier_company,
           qr_code_token = EXCLUDED.qr_code_token,
           status = EXCLUDED.status`,
      [
        ids.routeSingle,
        ids.routeDouble,
        ids.routeTomorrow,
        ids.routeClosed,
        tenantId,
        ids.vehicleTwo,
        ids.vehicleOne,
        ids.driverOne,
        ids.warehouse,
        ids.ownCarrier,
        ids.driverTwo,
        ids.carrier,
      ],
    );

    const remitos = [
      [ids.remitoSingleOne, "TEST-AUR-001", "Cliente Ficticio Aurora", "Sucursal Aurora Centro", 3000, 8, 12, 4, "pendiente", ids.routeSingle, ids.clientSingle, ids.branchSingleOne],
      [ids.remitoSingleTwo, "TEST-AUR-002", "Cliente Ficticio Aurora", "Sucursal Aurora Interior", 2000, 5, 8, 2, "pendiente", ids.routeSingle, ids.clientSingle, ids.branchSingleTwo],
      [ids.remitoDouble, "TEST-BOR-001", "Cliente Ficticio Boreal", "Sucursal Boreal Logística", 1500, 4, 6, 2, "pendiente", ids.routeDouble, ids.clientDouble, ids.branchDouble],
      [ids.remitoTomorrow, "TEST-AUR-003", "Cliente Ficticio Aurora", "Sucursal Aurora Centro", 1000, 3, 5, 2, "pendiente", ids.routeTomorrow, ids.clientSingle, ids.branchSingleOne],
      [ids.remitoDelivered, "TEST-HIS-001", "Cliente Ficticio Aurora", "Sucursal Aurora Centro", 600, 2, 4, 1, "entregado", ids.routeClosed, ids.clientSingle, ids.branchSingleOne],
      [ids.remitoPartial, "TEST-HIS-002", "Cliente Ficticio Boreal", "Sucursal Boreal Logística", 500, 2, 3, 1, "parcial", ids.routeClosed, ids.clientDouble, ids.branchDouble],
      [ids.remitoRejected, "TEST-HIS-003", "Cliente Ficticio Boreal", "Sucursal Boreal Logística", 400, 1, 2, 1, "rechazado", ids.routeClosed, ids.clientDouble, ids.branchDouble],
      [ids.remitoPendingOne, "TEST-PEN-001", "Cliente Ficticio Aurora", "Sucursal Aurora Centro", 2500, 6, 10, 4, "pendiente", null, ids.clientSingle, ids.branchSingleOne],
      [ids.remitoPendingTwo, "TEST-PEN-002", "Cliente Ficticio Boreal", "Sucursal Boreal Logística", 3000, 8, 12, 5, "pendiente", null, ids.clientDouble, ids.branchDouble],
    ] as const;
    for (const [
      id,
      number,
      clientName,
      branchName,
      weight,
      volume,
      packages,
      pallets,
      status,
      routeId,
      clientId,
      branchId,
    ] of remitos) {
      const branchAddress = await client.query<{ address: string }>(
        "SELECT address FROM client_warehouses WHERE id = $1",
        [branchId],
      );
      await client.query(
        `INSERT INTO remitos
          (id, tenant_id, remito_number, client_name, address, weight_kg,
           volume_m3, packages_count, pallets_count, status, route_id, origin_warehouse_id,
           client_id, client_warehouse_id, location, stop_order, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
                 (SELECT geom FROM client_warehouses WHERE id = $14), NULL,
                 CURRENT_TIMESTAMP)
         ON CONFLICT (id) DO UPDATE
         SET tenant_id = EXCLUDED.tenant_id,
             remito_number = EXCLUDED.remito_number,
             client_name = EXCLUDED.client_name,
             address = EXCLUDED.address,
             weight_kg = EXCLUDED.weight_kg,
             volume_m3 = EXCLUDED.volume_m3,
             packages_count = EXCLUDED.packages_count,
             pallets_count = EXCLUDED.pallets_count,
             status = EXCLUDED.status,
             route_id = EXCLUDED.route_id,
             origin_warehouse_id = EXCLUDED.origin_warehouse_id,
             client_id = EXCLUDED.client_id,
             client_warehouse_id = EXCLUDED.client_warehouse_id,
             location = EXCLUDED.location`,
        [
          id,
          tenantId,
          number,
          clientName,
          branchAddress.rows[0].address,
          weight,
          volume,
          packages,
          pallets,
          status,
          routeId,
          ids.warehouse,
          clientId,
          branchId,
        ],
      );
      void branchName;
    }

    await client.query(
      `INSERT INTO delivery_events
        (id, tenant_id, route_id, remito_id, driver_user_id, status,
         reason_code, notes, event_timestamp_utc)
       VALUES
         ('70000000-0000-4000-8000-000000000301', $1, $2, $3, $4,
          'entregado_conforme', NULL, 'Entrega ficticia para prueba', CURRENT_TIMESTAMP),
         ('70000000-0000-4000-8000-000000000302', $1, $2, $5, $6,
          'entrega_parcial', 'Faltante de mercadería', 'Entrega ficticia parcial', CURRENT_TIMESTAMP),
         ('70000000-0000-4000-8000-000000000303', $1, $2, $7, $6,
          'rechazado_total', 'Cliente cerrado', 'Rechazo ficticio para prueba', CURRENT_TIMESTAMP)
       ON CONFLICT (id) DO UPDATE
       SET tenant_id = EXCLUDED.tenant_id,
           route_id = EXCLUDED.route_id,
           remito_id = EXCLUDED.remito_id,
           driver_user_id = EXCLUDED.driver_user_id,
           status = EXCLUDED.status,
           reason_code = EXCLUDED.reason_code,
           notes = EXCLUDED.notes,
           event_timestamp_utc = EXCLUDED.event_timestamp_utc`,
      [
        tenantId,
        ids.routeClosed,
        ids.remitoDelivered,
        ids.driverTwo,
        ids.remitoPartial,
        ids.driverTwo,
        ids.remitoRejected,
      ],
    );

    const controls = [
      [ids.controlLights, "vehicle", "luces", "Estado de luces", "boolean", true, 1],
      [ids.controlTires, "vehicle", "cubiertas", "Estado de cubiertas", "boolean", true, 2],
      [ids.controlFireExtinguisher, "vehicle", "vencimiento_matafuego", "Vencimiento de matafuego", "date", false, 3],
      [ids.controlWaybills, "cargo", "remitos_cotejados", "Remitos cotejados", "boolean", true, 1],
      [ids.controlQuantities, "cargo", "cantidades_cotejadas", "Cantidades cotejadas", "boolean", true, 2],
    ] as const;
    for (const [id, category, key, label, valueType, required, order] of controls) {
      await client.query(
        `INSERT INTO tenant_control_definitions
          (id, tenant_id, category, control_key, label, value_type,
           is_required, is_active, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE, $8)
         ON CONFLICT (id) DO UPDATE
         SET tenant_id = EXCLUDED.tenant_id,
             category = EXCLUDED.category,
             control_key = EXCLUDED.control_key,
             label = EXCLUDED.label,
             value_type = EXCLUDED.value_type,
             is_required = EXCLUDED.is_required,
             is_active = TRUE,
             sort_order = EXCLUDED.sort_order`,
        [id, tenantId, category, key, label, valueType, required, order],
      );
    }

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  const tokens = Object.fromEntries(
    users.map((user) => [
      user.email,
      jwt.sign(
        { tenant_id: tenantId, role: user.role, roles: [user.role] },
        secret,
        { subject: user.id, expiresIn: "12h" },
      ),
    ]),
  );
  console.log(
    JSON.stringify(
      {
        tenant: "Empresa Ficticia de Prueba",
        password,
        users: users.map(({ email, name, role }) => ({ email, name, role })),
        carrier_companies: [
          { name: "Transporte Propio de Prueba", is_own_fleet: true },
          { name: "Fletes de Prueba Boreal", is_own_fleet: false },
        ],
        routes: [
          { code: "PRUEBA-UNICO-HOY", plate: "PRB100", controlMode: "control_unico" },
          { code: "PRUEBA-DOBLE-HOY", plate: "PRB200", controlMode: "doble_control" },
          { code: "PRUEBA-MANIANA", plate: "PRB100", controlMode: "control_unico" },
          { code: "PRUEBA-CERRADA", plate: "PRB200", controlMode: "doble_control" },
        ],
      },
      null,
      2,
    ),
  );
}

async function main(): Promise<void> {
  await applyMigrations();
  await seedData();
}

main()
  .catch((error: unknown) => {
    console.error("No se pudieron crear los datos de prueba manual:", error);
    process.exitCode = 1;
  })
  .finally(async () => pool.end());
