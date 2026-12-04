import "dotenv/config";
import type { PoolClient } from "pg";
import pool from "../src/config/db";

const tenantId = "40000000-0000-4000-8000-000000000001";
const adminEmail = "admin.demo@trackflow.local";

const ids = {
  ownCarrier: "41000000-0000-4000-8000-000000000001",
  externalCarrier: "41000000-0000-4000-8000-000000000002",
  warehouseAvellaneda: "41000000-0000-4000-8000-000000000011",
  warehouseLaPlata: "41000000-0000-4000-8000-000000000012",
  petroquimica: "41000000-0000-4000-8000-000000000021",
  siderca: "41000000-0000-4000-8000-000000000022",
  distribuidora: "41000000-0000-4000-8000-000000000023",
  plantaEnsenada: "41000000-0000-4000-8000-000000000031",
  baseCampana: "41000000-0000-4000-8000-000000000032",
  sidercaCampana: "41000000-0000-4000-8000-000000000033",
  depositoSur: "41000000-0000-4000-8000-000000000034",
  driverCarlos: "41000000-0000-4000-8000-000000000041",
  driverEsteban: "41000000-0000-4000-8000-000000000042",
  driverMarcelo: "41000000-0000-4000-8000-000000000043",
  vehicleAf123zz: "41000000-0000-4000-8000-000000000051",
  vehicleAc988xx: "41000000-0000-4000-8000-000000000052",
  vehicleAg777yy: "41000000-0000-4000-8000-000000000053",
  remito91201: "41000000-0000-4000-8000-000000000061",
  remito91202: "41000000-0000-4000-8000-000000000062",
  remito91203: "41000000-0000-4000-8000-000000000063",
  remito91204: "41000000-0000-4000-8000-000000000064",
} as const;

async function ensureUpsertSucceeded(
  client: PoolClient,
  statement: string,
  values: unknown[],
  entity: string,
): Promise<void> {
  const result = await client.query(statement, values);
  if (result.rowCount !== 1) {
    throw new Error(
      `${entity}: el identificador de prueba ya está asociado a otros datos; no se modificó.`,
    );
  }
}

async function seedIndustrialData(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const tenant = await client.query(
      "SELECT id FROM tenants WHERE id = $1 FOR UPDATE",
      [tenantId],
    );
    if (tenant.rowCount !== 1) {
      throw new Error("No existe el tenant de demostración; no se importaron datos.");
    }

    const admin = await client.query(
      "SELECT id FROM users WHERE tenant_id = $1 AND email = $2 AND role = 'admin'",
      [tenantId, adminEmail],
    );
    if (admin.rowCount !== 1) {
      throw new Error("No se encontró el administrador demo esperado; no se importaron datos.");
    }

    const carriers = [
      { id: ids.ownCarrier, name: "Flota Propia", own: true },
      { id: ids.externalCarrier, name: "Transportes del Sur (Tercerizado)", own: false },
    ];
    for (const carrier of carriers) {
      await ensureUpsertSucceeded(
        client,
        `INSERT INTO carrier_companies (id, tenant_id, name, is_own_fleet, is_active)
         VALUES ($1, $2, $3, $4, TRUE)
         ON CONFLICT (id) DO UPDATE
         SET name = EXCLUDED.name, is_own_fleet = EXCLUDED.is_own_fleet,
             is_active = TRUE
         WHERE carrier_companies.tenant_id = EXCLUDED.tenant_id`,
        [carrier.id, tenantId, carrier.name, carrier.own],
        "Transportista",
      );
    }

    const warehouses = [
      {
        id: ids.warehouseAvellaneda,
        name: "WH-01 - Planta Principal Avellaneda",
        address: "Av. Mitre 3500, Avellaneda, Buenos Aires",
        longitude: -58.3582,
        latitude: -34.6614,
      },
      {
        id: ids.warehouseLaPlata,
        name: "WH-02 - Depósito Parque Industrial",
        address: "Ruta Provincial 2 Km 45, La Plata",
        longitude: -57.9545,
        latitude: -34.9214,
      },
    ];
    for (const warehouse of warehouses) {
      await ensureUpsertSucceeded(
        client,
        `INSERT INTO tenant_warehouses (id, tenant_id, name, address, geom)
         VALUES ($1, $2, $3, $4, ST_SetSRID(ST_MakePoint($5, $6), 4326))
         ON CONFLICT (id) DO UPDATE
         SET name = EXCLUDED.name, address = EXCLUDED.address, geom = EXCLUDED.geom
         WHERE tenant_warehouses.tenant_id = EXCLUDED.tenant_id`,
        [
          warehouse.id,
          tenantId,
          warehouse.name,
          warehouse.address,
          warehouse.longitude,
          warehouse.latitude,
        ],
        "Depósito de origen",
      );
    }

    const clients = [
      {
        id: ids.petroquimica,
        name: "Petroquímica Cuyo S.A.",
        taxId: "30-71122334-4",
      },
      {
        id: ids.siderca,
        name: "Siderca S.A.I.C.",
        taxId: "30-50012345-9",
      },
      {
        id: ids.distribuidora,
        name: "Distribuidora del Sur S.R.L.",
        taxId: "30-68899112-2",
      },
    ];
    for (const enterpriseClient of clients) {
      await ensureUpsertSucceeded(
        client,
        `INSERT INTO clients (id, tenant_id, client_name, tax_id, is_portal_enabled)
         VALUES ($1, $2, $3, $4, TRUE)
         ON CONFLICT (id) DO UPDATE
         SET client_name = EXCLUDED.client_name, tax_id = EXCLUDED.tax_id,
             is_portal_enabled = TRUE, blocked_reason = NULL
         WHERE clients.tenant_id = EXCLUDED.tenant_id`,
        [
          enterpriseClient.id,
          tenantId,
          enterpriseClient.name,
          enterpriseClient.taxId,
        ],
        "Cliente",
      );
    }

    const branches = [
      {
        id: ids.plantaEnsenada,
        clientId: ids.petroquimica,
        name: "Planta Ensenada",
        address: "Camino Costanera S/N y Punta Lara, Ensenada",
      },
      {
        id: ids.baseCampana,
        clientId: ids.petroquimica,
        name: "Base Logística Campana",
        address: "Autopista Panamericana Km 75, Campana",
      },
      {
        id: ids.sidercaCampana,
        clientId: ids.siderca,
        name: "Centro Industrial Campana",
        address: "Av. Varela 750, Campana",
      },
      {
        id: ids.depositoSur,
        clientId: ids.distribuidora,
        name: "Depósito Central Sur",
        address: "Camino de Cintura Km 18, Lomas de Zamora",
      },
    ];
    for (const branch of branches) {
      await ensureUpsertSucceeded(
        client,
        `INSERT INTO client_warehouses (id, client_id, branch_name, address)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (id) DO UPDATE
         SET branch_name = EXCLUDED.branch_name, address = EXCLUDED.address
         WHERE client_warehouses.client_id = EXCLUDED.client_id`,
        [branch.id, branch.clientId, branch.name, branch.address],
        "Sucursal de cliente",
      );
    }

    const drivers = [
      {
        id: ids.driverCarlos,
        name: "Carlos Gómez",
        email: "carlos.gomez.demo@trackflow.local",
        carrierId: ids.ownCarrier,
        license: "32456789",
        expiration: "2028-04-12",
      },
      {
        id: ids.driverEsteban,
        name: "Esteban Pardo",
        email: "esteban.pardo.demo@trackflow.local",
        carrierId: ids.externalCarrier,
        license: "28991234",
        expiration: "2026-03-01",
      },
      {
        id: ids.driverMarcelo,
        name: "Marcelo Ruarte",
        email: "marcelo.ruarte.demo@trackflow.local",
        carrierId: ids.ownCarrier,
        license: "35123456",
        expiration: "2027-09-30",
      },
    ];
    for (const driver of drivers) {
      await ensureUpsertSucceeded(
        client,
        `INSERT INTO users
           (id, tenant_id, email, password_hash, full_name, role, roles,
            is_active, driver_license_expiration_date, driver_license_category)
         SELECT $1, $2, $3, admin.password_hash, $4, 'chofer',
                ARRAY['chofer']::TEXT[], TRUE, $5, 'C'
         FROM users admin
         WHERE admin.tenant_id = $2 AND admin.email = $6 AND admin.role = 'admin'
         ON CONFLICT (id) DO UPDATE
         SET email = EXCLUDED.email, full_name = EXCLUDED.full_name,
             role = EXCLUDED.role, roles = EXCLUDED.roles, is_active = TRUE,
             driver_license_expiration_date = EXCLUDED.driver_license_expiration_date,
             driver_license_category = EXCLUDED.driver_license_category
         WHERE users.tenant_id = EXCLUDED.tenant_id`,
        [
          driver.id,
          tenantId,
          driver.email,
          driver.name,
          driver.expiration,
          adminEmail,
        ],
        "Usuario de chofer",
      );
      await ensureUpsertSucceeded(
        client,
        `INSERT INTO drivers
           (id, tenant_id, carrier_id, user_id, name, license_number,
            license_expiration, is_active)
         VALUES ($1, $2, $3, $1, $4, $5, $6, TRUE)
         ON CONFLICT (id) DO UPDATE
         SET carrier_id = EXCLUDED.carrier_id, user_id = EXCLUDED.user_id,
             name = EXCLUDED.name,
             license_number = EXCLUDED.license_number,
             license_expiration = EXCLUDED.license_expiration, is_active = TRUE
         WHERE drivers.tenant_id = EXCLUDED.tenant_id`,
        [
          driver.id,
          tenantId,
          driver.carrierId,
          driver.name,
          driver.license,
          driver.expiration,
        ],
        "Chofer",
      );
    }

    const vehicles = [
      {
        id: ids.vehicleAf123zz,
        plate: "AF123ZZ",
        type: "Utilitario Chasis",
        weight: 1500,
        vtv: "2027-12-31",
        insurance: "2027-10-15",
        carrierId: ids.ownCarrier,
        carrierName: "Flota Propia",
      },
      {
        id: ids.vehicleAc988xx,
        plate: "AC988XX",
        type: "Camión Mediano",
        weight: 8000,
        vtv: "2026-05-10",
        insurance: "2027-08-20",
        carrierId: ids.externalCarrier,
        carrierName: "Transportes del Sur (Tercerizado)",
      },
      {
        id: ids.vehicleAg777yy,
        plate: "AG777YY",
        type: "Camión con Acoplado",
        weight: 22000,
        vtv: "2028-01-15",
        insurance: "2026-02-10",
        carrierId: ids.ownCarrier,
        carrierName: "Flota Propia",
      },
    ];
    for (const vehicle of vehicles) {
      await ensureUpsertSucceeded(
        client,
        `INSERT INTO vehicles
           (id, tenant_id, carrier_id, plate, vehicle_type, carrier_company,
            max_weight_kg, max_volume_m3, vtv_expiration_date,
            insurance_expiration_date, is_active)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 0, $8, $9, TRUE)
         ON CONFLICT (id) DO UPDATE
         SET carrier_id = EXCLUDED.carrier_id, plate = EXCLUDED.plate,
             vehicle_type = EXCLUDED.vehicle_type,
             carrier_company = EXCLUDED.carrier_company,
             max_weight_kg = EXCLUDED.max_weight_kg,
             vtv_expiration_date = EXCLUDED.vtv_expiration_date,
             insurance_expiration_date = EXCLUDED.insurance_expiration_date,
             is_active = TRUE
         WHERE vehicles.tenant_id = EXCLUDED.tenant_id`,
        [
          vehicle.id,
          tenantId,
          vehicle.carrierId,
          vehicle.plate,
          vehicle.type,
          vehicle.carrierName,
          vehicle.weight,
          vehicle.vtv,
          vehicle.insurance,
        ],
        "Vehículo",
      );
    }

    const vehicleTypeCapacities = [
      { type: "Utilitario Chasis", weight: 1500 },
      { type: "Camión con Acoplado", weight: 22000 },
    ];
    for (const typeCapacity of vehicleTypeCapacities) {
      await ensureUpsertSucceeded(
        client,
        `INSERT INTO tenant_vehicle_type_capacities
           (tenant_id, vehicle_type_key, vehicle_type, max_weight_kg,
            max_volume_m3, max_pallets, is_active)
         VALUES ($1, lower(btrim($2)), btrim($2), $3, 0, 0, TRUE)
         ON CONFLICT (tenant_id, vehicle_type_key) DO UPDATE
         SET vehicle_type = EXCLUDED.vehicle_type,
             max_weight_kg = EXCLUDED.max_weight_kg,
             is_active = TRUE
         WHERE tenant_vehicle_type_capacities.tenant_id = EXCLUDED.tenant_id`,
        [tenantId, typeCapacity.type, typeCapacity.weight],
        "Capacidad de tipo de unidad",
      );
    }

    const defaultDrivers = [
      { vehicleId: ids.vehicleAf123zz, driverId: ids.driverCarlos },
      { vehicleId: ids.vehicleAc988xx, driverId: ids.driverEsteban },
      { vehicleId: ids.vehicleAg777yy, driverId: ids.driverMarcelo },
    ];
    for (const assignment of defaultDrivers) {
      await ensureUpsertSucceeded(
        client,
        `UPDATE vehicles vehicle
         SET default_driver_id = driver_user.id
         FROM users driver_user
         JOIN drivers driver_profile
           ON driver_profile.user_id = driver_user.id
          AND driver_profile.tenant_id = driver_user.tenant_id
         WHERE vehicle.id = $1
           AND vehicle.tenant_id = $2
           AND driver_user.id = $3
           AND driver_user.tenant_id = $2
           AND driver_user.is_active = TRUE
           AND driver_profile.is_active = TRUE
           AND vehicle.carrier_id = driver_profile.carrier_id`,
        [assignment.vehicleId, tenantId, assignment.driverId],
        "Asignación predeterminada de chofer",
      );
    }

    const remitos = [
      {
        id: ids.remito91201,
        number: "0001-00091201",
        originId: ids.warehouseAvellaneda,
        clientId: ids.petroquimica,
        branchId: ids.plantaEnsenada,
        clientName: "Petroquímica Cuyo S.A.",
        address: "Camino Costanera S/N y Punta Lara, Ensenada",
        weight: 650,
        volume: 3.2,
      },
      {
        id: ids.remito91202,
        number: "0001-00091202",
        originId: ids.warehouseAvellaneda,
        clientId: ids.petroquimica,
        branchId: ids.baseCampana,
        clientName: "Petroquímica Cuyo S.A.",
        address: "Autopista Panamericana Km 75, Campana",
        weight: 1200,
        volume: 5.5,
      },
      {
        id: ids.remito91203,
        number: "0001-00091203",
        originId: ids.warehouseLaPlata,
        clientId: ids.siderca,
        branchId: ids.sidercaCampana,
        clientName: "Siderca S.A.I.C.",
        address: "Av. Varela 750, Campana",
        weight: 4500,
        volume: 14,
      },
      {
        id: ids.remito91204,
        number: "0001-00091204",
        originId: ids.warehouseLaPlata,
        clientId: ids.distribuidora,
        branchId: ids.depositoSur,
        clientName: "Distribuidora del Sur S.R.L.",
        address: "Camino de Cintura Km 18, Lomas de Zamora",
        weight: 850,
        volume: 4,
      },
    ];
    const conflictingRemitos = await client.query<{ remito_number: string }>(
      `SELECT remito_number FROM remitos
       WHERE tenant_id = $1 AND remito_number = ANY($2::varchar[])
         AND id <> ALL($3::uuid[])`,
      [tenantId, remitos.map(({ number }) => number), remitos.map(({ id }) => id)],
    );
    if (conflictingRemitos.rowCount) {
      throw new Error(
        `Ya existen otros registros con números de remito de este lote: ${
          conflictingRemitos.rows.map(({ remito_number }) => remito_number).join(", ")
        }. No se modificó ningún dato.`,
      );
    }

    for (const remito of remitos) {
      await ensureUpsertSucceeded(
        client,
        `INSERT INTO remitos
           (id, tenant_id, remito_number, client_name, address, weight_kg,
            volume_m3, packages_count, pallets_count, status, route_id,
            origin_warehouse_id, client_id, client_warehouse_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 0, 0, 'pendiente', NULL, $8, $9, $10)
         ON CONFLICT (id) DO UPDATE
         SET remito_number = EXCLUDED.remito_number,
             client_name = EXCLUDED.client_name, address = EXCLUDED.address,
             weight_kg = EXCLUDED.weight_kg, volume_m3 = EXCLUDED.volume_m3,
             status = 'pendiente', route_id = NULL,
             origin_warehouse_id = EXCLUDED.origin_warehouse_id,
             client_id = EXCLUDED.client_id,
             client_warehouse_id = EXCLUDED.client_warehouse_id
         WHERE remitos.tenant_id = EXCLUDED.tenant_id`,
        [
          remito.id,
          tenantId,
          remito.number,
          remito.clientName,
          remito.address,
          remito.weight,
          remito.volume,
          remito.originId,
          remito.clientId,
          remito.branchId,
        ],
        "Remito",
      );
    }

    await client.query("COMMIT");
    console.log("Importación industrial completada: 2 depósitos, 3 clientes, 4 sucursales, 3 choferes vinculados a usuarios, 3 vehículos con chofer predeterminado y 4 remitos.");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

void seedIndustrialData().catch((error: unknown) => {
  console.error("No se pudo completar la importación industrial:", error);
  process.exitCode = 1;
});
