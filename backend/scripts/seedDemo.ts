import "dotenv/config";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import pool from "../src/config/db";
import { applyMigrations } from "../src/services/migrations";

const demoPassword = "Demo2026!";
const tenantId = "40000000-0000-4000-8000-000000000001";
const ids = {
  admin: "40000000-0000-4000-8000-000000000011",
  dispatcher: "40000000-0000-4000-8000-000000000012",
  operatorOne: "40000000-0000-4000-8000-000000000013",
  operatorTwo: "40000000-0000-4000-8000-000000000014",
  driver: "40000000-0000-4000-8000-000000000015",
  driverTwo: "40000000-0000-4000-8000-000000000016",
  carrier: "40000000-0000-4000-8000-000000000021",
  warehouse: "40000000-0000-4000-8000-000000000031",
  clientOne: "40000000-0000-4000-8000-000000000041",
  clientTwo: "40000000-0000-4000-8000-000000000042",
  branchOne: "40000000-0000-4000-8000-000000000051",
  branchTwo: "40000000-0000-4000-8000-000000000052",
  vehicle: "40000000-0000-4000-8000-000000000061",
  vehicleExpired: "40000000-0000-4000-8000-000000000062",
  routeToday: "40000000-0000-4000-8000-000000000071",
};

const users = [
  {
    id: ids.admin,
    email: "admin.demo@trackflow.local",
    name: "Ana Administradora Demo",
    role: "admin",
  },
  {
    id: ids.dispatcher,
    email: "despachante.demo@trackflow.local",
    name: "Diego Despachante Demo",
    role: "despachante",
  },
  {
    id: ids.operatorOne,
    email: "operador1.demo@trackflow.local",
    name: "Operador Andén Uno",
    role: "operario_deposito",
  },
  {
    id: ids.operatorTwo,
    email: "operador2.demo@trackflow.local",
    name: "Operador Andén Dos",
    role: "operario_deposito",
  },
  {
    id: ids.driver,
    email: "chofer.demo@trackflow.local",
    name: "Carlos Chofer Demo",
    role: "chofer",
  },
  {
    id: ids.driverTwo,
    email: "chofer2.demo@trackflow.local",
    name: "Lucía Chofer Demo",
    role: "chofer",
  },
] as const;

async function seedData(): Promise<void> {
  const passwordHash = await bcrypt.hash(demoPassword, 12);
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    await client.query(
      `INSERT INTO tenants (id, company_name, subdomain, plan_type, max_monthly_remitos)
       VALUES ($1, 'Trackflow Empresa Demo', 'trackflow-demo', 'enterprise', 1000)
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
          VALUES ($1, $2, $3, $4, $5, $6, $7::TEXT[], TRUE,
                  CASE WHEN $8 THEN CURRENT_DATE + 730 ELSE NULL END,
                  CASE WHEN $8 THEN 'C' ELSE NULL END)
         ON CONFLICT (id) DO UPDATE
         SET tenant_id = EXCLUDED.tenant_id,
             email = EXCLUDED.email,
             password_hash = EXCLUDED.password_hash,
             full_name = EXCLUDED.full_name,
             role = EXCLUDED.role,
             roles = EXCLUDED.roles,
             is_active = TRUE,
             driver_license_expiration_date =
               EXCLUDED.driver_license_expiration_date,
             driver_license_category = EXCLUDED.driver_license_category`,
        [
          user.id,
          tenantId,
          user.email,
          passwordHash,
          user.name,
          user.role,
          [user.role],
          user.role === "chofer",
        ],
      );
    }

    await client.query(
      `INSERT INTO carrier_companies (id, tenant_id, name, is_own_fleet)
       VALUES ($1, $2, 'Transportes Demo', TRUE)
       ON CONFLICT (id) DO UPDATE
       SET tenant_id = EXCLUDED.tenant_id, name = EXCLUDED.name,
           is_own_fleet = EXCLUDED.is_own_fleet,
           is_active = TRUE`,
      [ids.carrier, tenantId],
    );

    await client.query(
      `INSERT INTO tenant_warehouses (id, tenant_id, name, address, geom)
       VALUES ($1, $2, 'Depósito Central Demo', 'Av. Mitre 1200, Avellaneda',
               ST_SetSRID(ST_MakePoint(-58.367, -34.662), 4326))
       ON CONFLICT (id) DO UPDATE
       SET tenant_id = EXCLUDED.tenant_id, name = EXCLUDED.name,
           address = EXCLUDED.address, geom = EXCLUDED.geom`,
      [ids.warehouse, tenantId],
    );

    await client.query(
      `INSERT INTO clients
        (id, tenant_id, client_name, tax_id, is_portal_enabled, blocked_reason)
       VALUES
        ($1, $3, 'YPF Cliente Demo', '30-00000001-9', TRUE, NULL),
        ($2, $3, 'Mercado del Sur Demo', '30-00000002-7', TRUE, NULL)
       ON CONFLICT (id) DO UPDATE
       SET tenant_id = EXCLUDED.tenant_id, client_name = EXCLUDED.client_name,
           tax_id = EXCLUDED.tax_id, is_portal_enabled = TRUE, blocked_reason = NULL`,
      [ids.clientOne, ids.clientTwo, tenantId],
    );

    await client.query(
      `INSERT INTO client_warehouses (id, client_id, branch_name, address, geom)
       VALUES
         ($1, $3, 'Planta Dock Sud', 'Camino General Belgrano 500',
          ST_SetSRID(ST_MakePoint(-58.340, -34.650), 4326)),
         ($2, $4, 'Sucursal Quilmes', 'Av. Calchaquí 1800, Quilmes',
          ST_SetSRID(ST_MakePoint(-58.270, -34.720), 4326))
       ON CONFLICT (id) DO UPDATE
       SET client_id = EXCLUDED.client_id, branch_name = EXCLUDED.branch_name,
           address = EXCLUDED.address, geom = EXCLUDED.geom`,
      [ids.branchOne, ids.branchTwo, ids.clientOne, ids.clientTwo],
    );

    await client.query(
      `INSERT INTO drivers
        (id, tenant_id, carrier_id, user_id, name, license_number, license_expiration,
         dni, phone)
       VALUES
         ($1, $2, $3, $4, 'Carlos Chofer Demo', 'LIC-DEMO-001', CURRENT_DATE + 730,
          '30123456', '+54 11 5555-0101'),
         ($5, $2, $3, $6, 'Lucía Chofer Demo', 'LIC-DEMO-002', CURRENT_DATE + 730,
          '28987654', '+54 11 5555-0102')
       ON CONFLICT (id) DO UPDATE
       SET tenant_id = EXCLUDED.tenant_id, carrier_id = EXCLUDED.carrier_id,
           user_id = EXCLUDED.user_id, name = EXCLUDED.name,
           license_number = EXCLUDED.license_number,
           license_expiration = EXCLUDED.license_expiration,
           dni = EXCLUDED.dni, phone = EXCLUDED.phone`,
      [
        "40000000-0000-4000-8000-000000000101",
        tenantId,
        ids.carrier,
        ids.driver,
        "40000000-0000-4000-8000-000000000102",
        ids.driverTwo,
      ],
    );

    await client.query(
      `INSERT INTO vehicles
        (id, tenant_id, carrier_id, plate, vehicle_type, carrier_company,
         max_weight_kg, max_volume_m3, vtv_expiration_date,
         insurance_expiration_date, is_active)
       VALUES
         ($1, $2, $3, 'AB123CD', 'Camión mediano', 'Transportes Demo',
          12000, 45, CURRENT_DATE + 365, CURRENT_DATE + 365, TRUE),
         ($4, $2, $3, 'AC456EF', 'Camión con documentos vencidos', 'Transportes Demo',
          8000, 30, CURRENT_DATE - 10, CURRENT_DATE - 5, TRUE)
       ON CONFLICT (id) DO UPDATE
       SET tenant_id = EXCLUDED.tenant_id, carrier_id = EXCLUDED.carrier_id,
           plate = EXCLUDED.plate, vehicle_type = EXCLUDED.vehicle_type,
           carrier_company = EXCLUDED.carrier_company,
           max_weight_kg = EXCLUDED.max_weight_kg,
           max_volume_m3 = EXCLUDED.max_volume_m3,
           vtv_expiration_date = EXCLUDED.vtv_expiration_date,
           insurance_expiration_date = EXCLUDED.insurance_expiration_date,
           is_active = EXCLUDED.is_active`,
      [ids.vehicle, tenantId, ids.carrier, ids.vehicleExpired],
    );

    await client.query(
      `INSERT INTO tenant_vehicle_type_capacities
         (tenant_id, vehicle_type_key, vehicle_type, max_pallets,
          max_weight_kg, max_volume_m3)
       VALUES ($1, 'camión mediano', 'Camión mediano', 26, 12000, 45)
       ON CONFLICT (tenant_id, vehicle_type_key)
       DO UPDATE SET vehicle_type = EXCLUDED.vehicle_type,
                     max_pallets = EXCLUDED.max_pallets,
                     max_weight_kg = EXCLUDED.max_weight_kg,
                     max_volume_m3 = EXCLUDED.max_volume_m3,
                     is_active = TRUE`,
      [tenantId],
    );

    await client.query(
      `INSERT INTO routes
        (id, tenant_id, route_code, vehicle_id, driver_id, scheduled_date,
         origin_warehouse_id, carrier_id, carrier_company, qr_code_token, status)
       VALUES ($1, $2, 'DEMO-HOY-001', $3, $4, CURRENT_DATE, $5, $6,
               'Transportes Demo', 'ROUTE-40000000-0000-4000-8000-000000000071',
               'en_curso')
       ON CONFLICT (id) DO UPDATE
       SET tenant_id = EXCLUDED.tenant_id, route_code = EXCLUDED.route_code,
           vehicle_id = EXCLUDED.vehicle_id, driver_id = EXCLUDED.driver_id,
           scheduled_date = EXCLUDED.scheduled_date,
           origin_warehouse_id = EXCLUDED.origin_warehouse_id,
           carrier_id = EXCLUDED.carrier_id,
           carrier_company = EXCLUDED.carrier_company,
           qr_code_token = EXCLUDED.qr_code_token,
           status = CASE
             WHEN EXISTS (
               SELECT 1
               FROM dispatch_audits audit
               WHERE audit.tenant_id = EXCLUDED.tenant_id
                 AND audit.route_id = EXCLUDED.id
                 AND audit.status = 'aprobado'
             )
             AND NOT EXISTS (
               SELECT 1
               FROM dock_nonconformity_reports report
               WHERE report.tenant_id = EXCLUDED.tenant_id
                 AND report.route_id = EXCLUDED.id
                 AND report.id = (
                   SELECT latest.id
                   FROM dock_nonconformity_reports latest
                   WHERE latest.tenant_id = EXCLUDED.tenant_id
                     AND latest.route_id = EXCLUDED.id
                   ORDER BY latest.created_at DESC, latest.id DESC
                   LIMIT 1
                 )
                 AND (
                   (report.vehicle_id = EXCLUDED.vehicle_id
                    AND (NOT report.vtv_valid OR NOT report.insurance_valid))
                   OR
                   (report.driver_user_id = EXCLUDED.driver_id
                    AND NOT report.license_valid)
                 )
             )
             THEN 'en_curso'
             ELSE EXCLUDED.status
           END`,
      [
        ids.routeToday,
        tenantId,
        ids.vehicle,
        ids.driver,
        ids.warehouse,
        ids.carrier,
      ],
    );

    const remitos = [
      {
        id: "40000000-0000-4000-8000-000000000201",
        number: "0001-00045891",
        client: "YPF Cliente Demo",
        address: "Camino General Belgrano 500, Dock Sud",
        weight: 1500,
        volume: 8.5,
        pallets: 4,
        status: "asignado",
        route: ids.routeToday,
        clientId: ids.clientOne,
        branchId: ids.branchOne,
      },
      {
        id: "40000000-0000-4000-8000-000000000202",
        number: "0001-00045892",
        client: "YPF Cliente Demo",
        address: "Camino General Belgrano 500, Dock Sud",
        weight: 800,
        volume: 4.2,
        pallets: 2,
        status: "entregado",
        route: ids.routeToday,
        clientId: ids.clientOne,
        branchId: ids.branchOne,
      },
      {
        id: "40000000-0000-4000-8000-000000000203",
        number: "0001-00045893",
        client: "Mercado del Sur Demo",
        address: "Av. Calchaquí 1800, Quilmes",
        weight: 550,
        volume: 3.1,
        pallets: 2,
        status: "parcial",
        route: ids.routeToday,
        clientId: ids.clientTwo,
        branchId: ids.branchTwo,
      },
      {
        id: "40000000-0000-4000-8000-000000000204",
        number: "0001-00045894",
        client: "Mercado del Sur Demo",
        address: "Av. Calchaquí 1800, Quilmes",
        weight: 300,
        volume: 1.8,
        pallets: 1,
        status: "rechazado",
        route: ids.routeToday,
        clientId: ids.clientTwo,
        branchId: ids.branchTwo,
      },
      ...Array.from({ length: 8 }, (_, index) => ({
        id: `40000000-0000-4000-8000-${(301 + index)
          .toString()
          .padStart(12, "0")}`,
        number: `0001-00046${String(1 + index).padStart(3, "0")}`,
        client: index % 2 === 0 ? "YPF Cliente Demo" : "Mercado del Sur Demo",
        address:
          index % 2 === 0
            ? "Camino General Belgrano 500, Dock Sud"
            : "Av. Calchaquí 1800, Quilmes",
        weight: 250 + index * 75,
        volume: 1.5 + index * 0.4,
        pallets: index + 1,
        status: "pendiente",
        route: null,
        clientId: index % 2 === 0 ? ids.clientOne : ids.clientTwo,
        branchId: index % 2 === 0 ? ids.branchOne : ids.branchTwo,
      })),
    ];

    for (const remito of remitos) {
      await client.query(
        `INSERT INTO remitos
          (id, tenant_id, remito_number, client_name, address, weight_kg,
           volume_m3, pallets_count, status, route_id, origin_warehouse_id, client_id,
           client_warehouse_id, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
                 CURRENT_TIMESTAMP)
         ON CONFLICT (id) DO UPDATE
         SET tenant_id = EXCLUDED.tenant_id,
             remito_number = EXCLUDED.remito_number,
             client_name = EXCLUDED.client_name,
             address = EXCLUDED.address,
             weight_kg = EXCLUDED.weight_kg,
             volume_m3 = EXCLUDED.volume_m3,
             pallets_count = EXCLUDED.pallets_count,
             status = EXCLUDED.status,
             route_id = EXCLUDED.route_id,
             origin_warehouse_id = EXCLUDED.origin_warehouse_id,
             client_id = EXCLUDED.client_id,
             client_warehouse_id = EXCLUDED.client_warehouse_id`,
        [
          remito.id,
          tenantId,
          remito.number,
          remito.client,
          remito.address,
          remito.weight,
          remito.volume,
          remito.pallets ?? 0,
          remito.status,
          remito.route,
          ids.warehouse,
          remito.clientId,
          remito.branchId,
        ],
      );
    }

    const deliveryEvents = [
      {
        id: "40000000-0000-4000-8000-000000000401",
        remitoId: "40000000-0000-4000-8000-000000000202",
        status: "entregado_conforme",
        reason: null,
      },
      {
        id: "40000000-0000-4000-8000-000000000402",
        remitoId: "40000000-0000-4000-8000-000000000203",
        status: "entrega_parcial",
        reason: "Faltante de mercadería",
      },
      {
        id: "40000000-0000-4000-8000-000000000403",
        remitoId: "40000000-0000-4000-8000-000000000204",
        status: "rechazado_total",
        reason: "Cliente cerrado",
      },
    ];

    for (const event of deliveryEvents) {
      await client.query(
        `INSERT INTO delivery_events
          (id, tenant_id, route_id, remito_id, driver_user_id, status,
           reason_code, notes, event_timestamp_utc)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'Evento de ejemplo para reportes',
                 CURRENT_TIMESTAMP)
         ON CONFLICT (id) DO UPDATE
         SET tenant_id = EXCLUDED.tenant_id, route_id = EXCLUDED.route_id,
             remito_id = EXCLUDED.remito_id,
             driver_user_id = EXCLUDED.driver_user_id,
             status = EXCLUDED.status, reason_code = EXCLUDED.reason_code,
             notes = EXCLUDED.notes,
             event_timestamp_utc = EXCLUDED.event_timestamp_utc`,
        [
          event.id,
          tenantId,
          ids.routeToday,
          event.remitoId,
          ids.driver,
          event.status,
          event.reason,
        ],
      );
    }

    await client.query(
      `INSERT INTO vehicle_inspections
        (id, tenant_id, vehicle_id, inspector_user_id, carrier_company,
         plate, vtv_expiration_date, is_vtv_valid, status, control_date)
       VALUES
         ('40000000-0000-4000-8000-000000000501', $1, $2, $3,
          'Transportes Demo', 'AB123CD', CURRENT_DATE + 365, TRUE,
          'aprobado', CURRENT_TIMESTAMP),
         ('40000000-0000-4000-8000-000000000502', $1, $4, $3,
          'Transportes Demo', 'AC456EF', CURRENT_DATE - 10, FALSE,
          'bloqueado_operativo', CURRENT_TIMESTAMP)
       ON CONFLICT (id) DO UPDATE
       SET tenant_id = EXCLUDED.tenant_id, vehicle_id = EXCLUDED.vehicle_id,
           inspector_user_id = EXCLUDED.inspector_user_id,
           carrier_company = EXCLUDED.carrier_company, plate = EXCLUDED.plate,
           vtv_expiration_date = EXCLUDED.vtv_expiration_date,
           is_vtv_valid = EXCLUDED.is_vtv_valid, status = EXCLUDED.status,
           control_date = EXCLUDED.control_date`,
      [tenantId, ids.vehicle, ids.admin, ids.vehicleExpired],
    );

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function main(): Promise<void> {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error("JWT_SECRET debe estar configurado para emitir los JWT demo.");
  }

  await applyMigrations();
  await seedData();

  const tokens = users
    .filter((user) => user.role === "admin" || user.role === "despachante")
    .map((user) => ({
      role: user.role,
      email: user.email,
      token: jwt.sign(
        {
          tenant_id: tenantId,
          role: user.role,
          roles: [user.role],
        },
        secret,
        { subject: user.id, expiresIn: "12h" },
      ),
    }));

  const tokenFile = path.resolve(__dirname, "../.demo-jwts.txt");
  await writeFile(
    tokenFile,
    tokens.map((token) => `${token.role.toUpperCase()} ${token.email}\n${token.token}`).join("\n\n") +
      "\n",
    { mode: 0o600 },
  );

  console.log("\nDatos demo listos. Contraseña compartida: " + demoPassword);
  console.log("Administrador: admin.demo@trackflow.local");
  console.log("Despachante: despachante.demo@trackflow.local");
  console.log("Chofer móvil: chofer.demo@trackflow.local");
  console.log("Operadores de andén: operador1.demo@trackflow.local / operador2.demo@trackflow.local");
  console.log("Vehículo vigente: AB123CD | Vehículo vencido: AC456EF");
  console.log("Ruta de demostración: DEMO-HOY-001");
  console.log("JWT de admin y despachante (válidos por 12 horas):");
  console.log(tokenFile);
}

main()
  .catch((error: unknown) => {
    console.error("No se pudieron preparar los datos demo:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
