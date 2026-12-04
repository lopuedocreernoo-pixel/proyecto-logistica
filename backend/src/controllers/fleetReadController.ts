import type { RequestHandler } from "express";
import pool from "../config/db";

export const getTenantFleet: RequestHandler = async (_req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  if (!authenticatedUser) {
    res.status(401).json({ error: "Se requiere autenticación." });
    return;
  }

  try {
    const [vehicles, drivers, carriers, vehicleTypes, driverProfiles] = await Promise.all([
      pool.query(
        `SELECT
           v.id,
           v.plate,
           v.vehicle_type,
           v.carrier_id,
           v.carrier_company,
           c.name AS carrier_name,
           v.default_driver_id,
           COALESCE(default_profile.name, default_user.full_name) AS default_driver_name,
           COALESCE(type_capacity.max_weight_kg, v.max_weight_kg) AS max_weight_kg,
           COALESCE(type_capacity.max_volume_m3, v.max_volume_m3) AS max_volume_m3,
           COALESCE(type_capacity.max_pallets, 0) AS max_pallets,
           v.vtv_expiration_date,
           v.insurance_expiration_date,
           v.is_active
         FROM vehicles v
         LEFT JOIN carrier_companies c
           ON c.id = v.carrier_id AND c.tenant_id = v.tenant_id
         LEFT JOIN tenant_vehicle_type_capacities type_capacity
           ON type_capacity.tenant_id = v.tenant_id
          AND type_capacity.vehicle_type_key = lower(btrim(v.vehicle_type))
         LEFT JOIN users default_user
           ON default_user.id = v.default_driver_id
          AND default_user.tenant_id = v.tenant_id
         LEFT JOIN drivers default_profile
           ON default_profile.user_id = default_user.id
          AND default_profile.tenant_id = default_user.tenant_id
         WHERE v.tenant_id = $1
         ORDER BY v.plate
         LIMIT 500`,
        [authenticatedUser.tenantId],
      ),
      pool.query(
        `SELECT
           u.id,
           COALESCE(d.name, u.full_name) AS name,
           u.email,
           COALESCE(d.license_number, '') AS license_number,
           COALESCE(d.license_expiration, u.driver_license_expiration_date)
             AS license_expiration_date,
           d.carrier_id,
           COALESCE(c.name, '') AS carrier_name,
           COALESCE(c.is_own_fleet, TRUE) AS is_own_fleet,
           u.is_active
         FROM users u
         LEFT JOIN drivers d
           ON d.user_id = u.id AND d.tenant_id = u.tenant_id
         LEFT JOIN carrier_companies c
           ON c.id = d.carrier_id AND c.tenant_id = u.tenant_id
         WHERE u.tenant_id = $1
           AND (d.id IS NULL OR d.is_active = TRUE)
           AND (d.carrier_id IS NULL OR c.is_active = TRUE)
           AND (u.role = 'chofer' OR 'chofer' = ANY(u.roles))
         ORDER BY COALESCE(d.name, u.full_name)
         LIMIT 500`,
        [authenticatedUser.tenantId],
      ),
      pool.query(
        `SELECT id, name, is_own_fleet, is_active
         FROM carrier_companies
         WHERE tenant_id = $1
         ORDER BY name
         LIMIT 200`,
        [authenticatedUser.tenantId],
      ),
      pool.query(
        `SELECT
           vehicle_type_key,
           vehicle_type,
           max_weight_kg,
           max_volume_m3,
           max_pallets,
           is_active
         FROM tenant_vehicle_type_capacities
         WHERE tenant_id = $1
         ORDER BY vehicle_type`,
        [authenticatedUser.tenantId],
      ),
      pool.query(
        `SELECT d.id, d.user_id, d.name, d.dni, d.phone, d.carrier_id, d.is_active,
                c.name AS carrier_name
         FROM drivers d
         LEFT JOIN carrier_companies c
           ON c.id = d.carrier_id AND c.tenant_id = d.tenant_id
         WHERE d.tenant_id = $1
         ORDER BY d.name
         LIMIT 500`,
        [authenticatedUser.tenantId],
      ),
    ]);

    res.status(200).json({
      vehicles: vehicles.rows,
      drivers: drivers.rows,
      carriers: carriers.rows,
      vehicleTypes: vehicleTypes.rows,
      driverProfiles: driverProfiles.rows,
    });
  } catch (error) {
    next(error);
  }
};

export const setVehicleTypePalletCapacity: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const vehicleType =
    typeof req.params.vehicleType === "string" ? req.params.vehicleType.trim() : "";
  const maxPallets = req.body?.max_pallets;

  if (
    !authenticatedUser ||
    vehicleType.length === 0 ||
    vehicleType.length > 120 ||
    typeof maxPallets !== "number" ||
    !Number.isInteger(maxPallets) ||
    maxPallets < 0 ||
    maxPallets > 1_000_000
  ) {
    res.status(400).json({
      error: "Ingresá un tipo de camión y una capacidad de pallets entera entre 0 y 1.000.000.",
    });
    return;
  }

  try {
    const vehicleTypeExists = await pool.query<{
      max_weight_kg: string;
      max_volume_m3: string;
    }>(
      `SELECT max_weight_kg::text, max_volume_m3::text
       FROM tenant_vehicle_type_capacities
       WHERE tenant_id = $1 AND vehicle_type_key = lower(btrim($2))
       LIMIT 1`,
      [authenticatedUser.tenantId, vehicleType],
    );
    if (vehicleTypeExists.rowCount !== 1) {
      res.status(404).json({ error: "El tipo de camión no existe en la flota de esta empresa." });
      return;
    }
    if (
      Number(vehicleTypeExists.rows[0].max_weight_kg) <= 0 &&
      Number(vehicleTypeExists.rows[0].max_volume_m3) <= 0 &&
      maxPallets <= 0
    ) {
      res.status(400).json({
        error: "El tipo de unidad debe conservar al menos una capacidad válida en kg, m³ o pallets.",
      });
      return;
    }

    await pool.query(
      `INSERT INTO tenant_vehicle_type_capacities
         (tenant_id, vehicle_type_key, vehicle_type, max_pallets, updated_at)
       VALUES ($1, lower(btrim($2)), btrim($2), $3, CURRENT_TIMESTAMP)
       ON CONFLICT (tenant_id, vehicle_type_key)
       DO UPDATE SET vehicle_type = EXCLUDED.vehicle_type,
                     max_pallets = EXCLUDED.max_pallets,
                     updated_at = CURRENT_TIMESTAMP`,
      [authenticatedUser.tenantId, vehicleType, maxPallets],
    );
    res.status(200).json({ message: "Capacidad de pallets actualizada." });
  } catch (error) {
    next(error);
  }
};

export const createVehicleType: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const vehicleType =
    typeof req.body?.vehicle_type === "string" ? req.body.vehicle_type.trim() : "";
  const maxWeight = req.body?.max_weight_kg;
  const maxVolume = req.body?.max_volume_m3;
  const maxPallets = req.body?.max_pallets;

  if (
    !authenticatedUser ||
    vehicleType.length === 0 ||
    vehicleType.length > 120 ||
    typeof maxWeight !== "number" ||
    !Number.isFinite(maxWeight) ||
    maxWeight < 0 ||
    maxWeight > 1_000_000 ||
    typeof maxVolume !== "number" ||
    !Number.isFinite(maxVolume) ||
    maxVolume < 0 ||
    maxVolume > 1_000_000 ||
    typeof maxPallets !== "number" ||
    !Number.isInteger(maxPallets) ||
    maxPallets < 0 ||
    maxPallets > 1_000_000 ||
    (maxWeight === 0 && maxVolume === 0 && maxPallets === 0)
  ) {
    res.status(400).json({
      error: "Ingresá el tipo y al menos una capacidad válida en kg, m³ o pallets.",
    });
    return;
  }

  try {
    const result = await pool.query(
      `INSERT INTO tenant_vehicle_type_capacities
         (tenant_id, vehicle_type_key, vehicle_type, max_weight_kg,
          max_volume_m3, max_pallets)
       VALUES ($1, lower(btrim($2)), btrim($2), $3, $4, $5)
       ON CONFLICT (tenant_id, vehicle_type_key) DO NOTHING
       RETURNING vehicle_type_key`,
      [authenticatedUser.tenantId, vehicleType, maxWeight, maxVolume, maxPallets],
    );
    if (result.rowCount !== 1) {
      res.status(409).json({ error: "Ya existe ese tipo de camión en la flota." });
      return;
    }
    res.status(201).json({ message: "Tipo de camión creado correctamente." });
  } catch (error) {
    next(error);
  }
};

export const createVehicleUnit: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const plate =
    typeof req.body?.plate === "string" ? req.body.plate.trim().toUpperCase() : "";
  const vehicleTypeKey =
    typeof req.body?.vehicle_type_key === "string"
      ? req.body.vehicle_type_key.trim().toLocaleLowerCase("es-AR")
      : "";
  const carrierId = req.body?.carrier_id;
  const vtvExpirationDate = req.body?.vtv_expiration_date;
  const insuranceExpirationDate = req.body?.insurance_expiration_date;
  const uuidPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const datePattern = /^\d{4}-\d{2}-\d{2}$/;
  const isValidDate = (value: unknown): value is string => {
    if (typeof value !== "string" || !datePattern.test(value)) return false;
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  };

  if (
    !authenticatedUser ||
    !/^[A-Z0-9-]{3,20}$/.test(plate) ||
    vehicleTypeKey.length === 0 ||
    vehicleTypeKey.length > 120 ||
    typeof carrierId !== "string" ||
    !uuidPattern.test(carrierId) ||
    !isValidDate(vtvExpirationDate) ||
    !isValidDate(insuranceExpirationDate)
  ) {
    res.status(400).json({
      error: "Ingresá una patente, tipo de camión, transportista y vencimientos válidos.",
    });
    return;
  }

  try {
    const [vehicleType, carrier] = await Promise.all([
      pool.query<{
        vehicle_type: string;
        max_weight_kg: string;
        max_volume_m3: string;
      }>(
        `SELECT vehicle_type, max_weight_kg::text, max_volume_m3::text
         FROM tenant_vehicle_type_capacities
         WHERE tenant_id = $1 AND vehicle_type_key = $2 AND is_active = TRUE`,
        [authenticatedUser.tenantId, vehicleTypeKey],
      ),
      pool.query<{ name: string }>(
        `SELECT name FROM carrier_companies
         WHERE id = $1 AND tenant_id = $2 AND is_active = TRUE`,
        [carrierId, authenticatedUser.tenantId],
      ),
    ]);
    if (vehicleType.rowCount !== 1) {
      res.status(400).json({ error: "Seleccioná un tipo de camión activo de esta flota." });
      return;
    }
    if (carrier.rowCount !== 1) {
      res.status(400).json({ error: "La empresa seleccionada no pertenece a esta flota." });
      return;
    }

    const inserted = await pool.query<{ id: string }>(
      `INSERT INTO vehicles
         (tenant_id, carrier_id, plate, vehicle_type, carrier_company,
          max_weight_kg, max_volume_m3, vtv_expiration_date,
          insurance_expiration_date, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, TRUE)
       RETURNING id`,
      [
        authenticatedUser.tenantId,
        carrierId,
        plate,
        vehicleType.rows[0].vehicle_type,
        carrier.rows[0].name,
        vehicleType.rows[0].max_weight_kg,
        vehicleType.rows[0].max_volume_m3,
        vtvExpirationDate,
        insuranceExpirationDate,
      ],
    );
    res.status(201).json({
      message: `Unidad ${plate} agregada correctamente.`,
      vehicle_id: inserted.rows[0].id,
    });
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "23505"
    ) {
      res.status(409).json({ error: `La patente ${plate} ya está registrada en esta flota.` });
      return;
    }
    next(error);
  }
};

export const updateVehicleType: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const currentType =
    typeof req.params.vehicleType === "string" ? req.params.vehicleType.trim() : "";
  const vehicleType =
    typeof req.body?.vehicle_type === "string" ? req.body.vehicle_type.trim() : "";
  const maxWeight = req.body?.max_weight_kg;
  const maxVolume = req.body?.max_volume_m3;
  const maxPallets = req.body?.max_pallets;

  if (
    !authenticatedUser ||
    currentType.length === 0 ||
    currentType.length > 120 ||
    vehicleType.length === 0 ||
    vehicleType.length > 120 ||
    typeof maxWeight !== "number" ||
    !Number.isFinite(maxWeight) ||
    maxWeight < 0 ||
    maxWeight > 1_000_000 ||
    typeof maxVolume !== "number" ||
    !Number.isFinite(maxVolume) ||
    maxVolume < 0 ||
    maxVolume > 1_000_000 ||
    typeof maxPallets !== "number" ||
    !Number.isInteger(maxPallets) ||
    maxPallets < 0 ||
    maxPallets > 1_000_000 ||
    (maxWeight === 0 && maxVolume === 0 && maxPallets === 0)
  ) {
    res.status(400).json({ error: "Ingresá el tipo y al menos una capacidad válida en kg, m³ o pallets." });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const duplicate = await client.query(
      `SELECT 1 FROM tenant_vehicle_type_capacities
       WHERE tenant_id = $1
         AND vehicle_type_key = lower(btrim($2))
         AND vehicle_type_key <> lower(btrim($3))
       FOR UPDATE`,
      [authenticatedUser.tenantId, vehicleType, currentType],
    );
    if (duplicate.rowCount) {
      await client.query("ROLLBACK");
      res.status(409).json({ error: "Ya existe ese tipo de camión en la flota." });
      return;
    }

    const updated = await client.query(
      `UPDATE tenant_vehicle_type_capacities
       SET vehicle_type_key = lower(btrim($3)),
           vehicle_type = btrim($3),
           max_weight_kg = $4,
           max_volume_m3 = $5,
           max_pallets = $6,
           updated_at = CURRENT_TIMESTAMP
       WHERE tenant_id = $1 AND vehicle_type_key = lower(btrim($2))
       RETURNING vehicle_type_key`,
      [authenticatedUser.tenantId, currentType, vehicleType, maxWeight, maxVolume, maxPallets],
    );
    if (updated.rowCount !== 1) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "No se encontró el tipo de camión." });
      return;
    }

    await client.query(
      `UPDATE vehicles
       SET vehicle_type = btrim($3)
       WHERE tenant_id = $1 AND lower(btrim(vehicle_type)) = lower(btrim($2))`,
      [authenticatedUser.tenantId, currentType, vehicleType],
    );
    await client.query("COMMIT");
    res.status(200).json({ message: "Tipo de camión actualizado correctamente." });
  } catch (error) {
    await client.query("ROLLBACK");
    next(error);
  } finally {
    client.release();
  }
};

export const deleteVehicleType: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const vehicleType =
    typeof req.params.vehicleType === "string" ? req.params.vehicleType.trim() : "";
  if (!authenticatedUser || vehicleType.length === 0 || vehicleType.length > 120) {
    res.status(400).json({ error: "El tipo de camión seleccionado no es válido." });
    return;
  }

  try {
    const result = await pool.query(
      `DELETE FROM tenant_vehicle_type_capacities
       WHERE tenant_id = $1 AND vehicle_type_key = lower(btrim($2))
       RETURNING vehicle_type`,
      [authenticatedUser.tenantId, vehicleType],
    );
    if (result.rowCount !== 1) {
      res.status(404).json({ error: "No se encontró el tipo de camión." });
      return;
    }
    res.status(200).json({
      message: `${result.rows[0].vehicle_type} se eliminó de la base de datos. Las unidades existentes se conservaron, pero no podrán usarse en nuevas rutas hasta asignarles un tipo activo.`,
    });
  } catch (error) {
    next(error);
  }
};

export const updateCarrierCompany: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const carrierId = typeof req.params.carrierId === "string" ? req.params.carrierId : "";
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  const isOwnFleet = req.body?.is_own_fleet;
  const uuidPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  if (
    !authenticatedUser ||
    !uuidPattern.test(carrierId) ||
    name.length === 0 ||
    name.length > 255 ||
    typeof isOwnFleet !== "boolean"
  ) {
    res.status(400).json({ error: "Ingresá un nombre y tipo de transporte válidos." });
    return;
  }
  try {
    const duplicate = await pool.query(
      `SELECT 1 FROM carrier_companies
       WHERE tenant_id = $1 AND lower(btrim(name)) = lower(btrim($2)) AND id <> $3
       LIMIT 1`,
      [authenticatedUser.tenantId, name, carrierId],
    );
    if (duplicate.rowCount) {
      res.status(409).json({ error: "Ya existe una empresa con ese nombre." });
      return;
    }
    const result = await pool.query(
      `UPDATE carrier_companies
       SET name = btrim($3), is_own_fleet = $4
       WHERE id = $1 AND tenant_id = $2
       RETURNING id`,
      [carrierId, authenticatedUser.tenantId, name, isOwnFleet],
    );
    if (result.rowCount !== 1) {
      res.status(404).json({ error: "No se encontró una empresa activa para modificar." });
      return;
    }
    await pool.query(
      `UPDATE vehicles SET carrier_company = $3
       WHERE tenant_id = $1 AND carrier_id = $2`,
      [authenticatedUser.tenantId, carrierId, name],
    );
    res.status(200).json({ message: "Empresa de transporte actualizada." });
  } catch (error) {
    next(error);
  }
};

export const retireCarrierCompany: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const carrierId = typeof req.params.carrierId === "string" ? req.params.carrierId : "";
  const uuidPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!authenticatedUser || !uuidPattern.test(carrierId)) {
    res.status(400).json({ error: "La empresa seleccionada no es válida." });
    return;
  }
  try {
    const result = await pool.query(
      `UPDATE carrier_companies SET is_active = FALSE
       WHERE id = $1 AND tenant_id = $2 AND is_active = TRUE
       RETURNING name`,
      [carrierId, authenticatedUser.tenantId],
    );
    if (result.rowCount !== 1) {
      res.status(404).json({ error: "No se encontró una empresa activa." });
      return;
    }
    res.status(200).json({
      message: `${result.rows[0].name} se retiró; sus unidades e historial se conservaron.`,
    });
  } catch (error) {
    next(error);
  }
};

export const restoreCarrierCompany: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const carrierId = typeof req.params.carrierId === "string" ? req.params.carrierId : "";
  const uuidPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!authenticatedUser || !uuidPattern.test(carrierId)) {
    res.status(400).json({ error: "La empresa seleccionada no es válida." });
    return;
  }
  try {
    const result = await pool.query(
      `UPDATE carrier_companies SET is_active = TRUE
       WHERE id = $1 AND tenant_id = $2 AND is_active = FALSE
       RETURNING name`,
      [carrierId, authenticatedUser.tenantId],
    );
    if (result.rowCount !== 1) {
      res.status(404).json({ error: "No se encontró una empresa retirada." });
      return;
    }
    res.status(200).json({ message: `${result.rows[0].name} volvió a estar activa.` });
  } catch (error) {
    next(error);
  }
};

export const updateDriverProfile: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const driverId = typeof req.params.driverId === "string" ? req.params.driverId : "";
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  const dni = typeof req.body?.dni === "string" ? req.body.dni.trim() : "";
  const phone = typeof req.body?.phone === "string" ? req.body.phone.trim() : "";
  const carrierId = req.body?.carrier_id;
  const uuidPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (
    !authenticatedUser ||
    !uuidPattern.test(driverId) ||
    name.length === 0 ||
    name.length > 255 ||
    !/^\d{6,12}$/.test(dni) ||
    !/^[0-9+() .-]{6,30}$/.test(phone) ||
    typeof carrierId !== "string" ||
    !uuidPattern.test(carrierId)
  ) {
    res.status(400).json({ error: "Ingresá nombre, DNI, teléfono y empresa válidos." });
    return;
  }
  try {
    const carrier = await pool.query(
      `SELECT 1 FROM carrier_companies
       WHERE id = $1 AND tenant_id = $2 AND is_active = TRUE`,
      [carrierId, authenticatedUser.tenantId],
    );
    if (carrier.rowCount !== 1) {
      res.status(400).json({ error: "Seleccioná una empresa activa de esta flota." });
      return;
    }
    const result = await pool.query(
      `UPDATE drivers
       SET name = $3, dni = $4, phone = $5, carrier_id = $6
       WHERE id = $1 AND tenant_id = $2
       RETURNING id`,
      [driverId, authenticatedUser.tenantId, name, dni, phone, carrierId],
    );
    if (result.rowCount !== 1) {
      res.status(404).json({ error: "No se encontró una ficha de chofer activa." });
      return;
    }
    res.status(200).json({ message: "Ficha de chofer actualizada." });
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "23505"
    ) {
      res.status(409).json({ error: "Ya existe un chofer registrado con ese DNI." });
      return;
    }
    next(error);
  }
};

export const retireDriverProfile: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const driverId = typeof req.params.driverId === "string" ? req.params.driverId : "";
  const uuidPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!authenticatedUser || !uuidPattern.test(driverId)) {
    res.status(400).json({ error: "La ficha de chofer seleccionada no es válida." });
    return;
  }
  try {
    const result = await pool.query(
      `UPDATE drivers SET is_active = FALSE
       WHERE id = $1 AND tenant_id = $2 AND is_active = TRUE
       RETURNING name`,
      [driverId, authenticatedUser.tenantId],
    );
    if (result.rowCount !== 1) {
      res.status(404).json({ error: "No se encontró una ficha de chofer activa." });
      return;
    }
    res.status(200).json({
      message: `La ficha de ${result.rows[0].name} se retiró; el historial se conservó.`,
    });
  } catch (error) {
    next(error);
  }
};

export const restoreDriverProfile: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const driverId = typeof req.params.driverId === "string" ? req.params.driverId : "";
  const uuidPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!authenticatedUser || !uuidPattern.test(driverId)) {
    res.status(400).json({ error: "La ficha de chofer seleccionada no es válida." });
    return;
  }
  try {
    const result = await pool.query(
      `UPDATE drivers d SET is_active = TRUE
       WHERE d.id = $1 AND d.tenant_id = $2 AND d.is_active = FALSE
         AND EXISTS (
           SELECT 1 FROM carrier_companies c
           WHERE c.id = d.carrier_id AND c.tenant_id = d.tenant_id AND c.is_active = TRUE
         )
       RETURNING d.name`,
      [driverId, authenticatedUser.tenantId],
    );
    if (result.rowCount !== 1) {
      res.status(404).json({ error: "No se encontró la ficha o su empresa está retirada." });
      return;
    }
    res.status(200).json({ message: `La ficha de ${result.rows[0].name} volvió a estar activa.` });
  } catch (error) {
    next(error);
  }
};

export const updateVehicleUnit: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const vehicleId = typeof req.params.vehicleId === "string" ? req.params.vehicleId : "";
  const plate =
    typeof req.body?.plate === "string" ? req.body.plate.trim().toUpperCase() : "";
  const vehicleTypeKey =
    typeof req.body?.vehicle_type_key === "string"
      ? req.body.vehicle_type_key.trim().toLocaleLowerCase("es-AR")
      : "";
  const carrierId = req.body?.carrier_id;
  const vtvExpirationDate = req.body?.vtv_expiration_date;
  const insuranceExpirationDate = req.body?.insurance_expiration_date;
  const uuidPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const datePattern = /^\d{4}-\d{2}-\d{2}$/;
  const isValidDate = (value: unknown): value is string => {
    if (typeof value !== "string" || !datePattern.test(value)) return false;
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  };
  if (
    !authenticatedUser ||
    !uuidPattern.test(vehicleId) ||
    !/^[A-Z0-9-]{3,20}$/.test(plate) ||
    vehicleTypeKey.length === 0 ||
    vehicleTypeKey.length > 120 ||
    typeof carrierId !== "string" ||
    !uuidPattern.test(carrierId) ||
    !isValidDate(vtvExpirationDate) ||
    !isValidDate(insuranceExpirationDate)
  ) {
    res.status(400).json({ error: "Ingresá patente, tipo, empresa y vencimientos válidos." });
    return;
  }
  try {
    const [vehicleType, carrier] = await Promise.all([
      pool.query<{
        vehicle_type: string;
        max_weight_kg: string;
        max_volume_m3: string;
      }>(
        `SELECT vehicle_type, max_weight_kg::text, max_volume_m3::text
         FROM tenant_vehicle_type_capacities
         WHERE tenant_id = $1 AND vehicle_type_key = $2 AND is_active = TRUE`,
        [authenticatedUser.tenantId, vehicleTypeKey],
      ),
      pool.query<{ name: string }>(
        `SELECT name FROM carrier_companies
         WHERE id = $1 AND tenant_id = $2 AND is_active = TRUE`,
        [carrierId, authenticatedUser.tenantId],
      ),
    ]);
    if (vehicleType.rowCount !== 1 || carrier.rowCount !== 1) {
      res.status(400).json({ error: "Elegí un tipo y una empresa activos de esta flota." });
      return;
    }
    const result = await pool.query(
      `UPDATE vehicles
       SET plate = $3, vehicle_type = $4, carrier_id = $5, carrier_company = $6,
           max_weight_kg = $7, max_volume_m3 = $8,
           vtv_expiration_date = $9, insurance_expiration_date = $10
       WHERE id = $1 AND tenant_id = $2
       RETURNING id`,
      [
        vehicleId,
        authenticatedUser.tenantId,
        plate,
        vehicleType.rows[0].vehicle_type,
        carrierId,
        carrier.rows[0].name,
        vehicleType.rows[0].max_weight_kg,
        vehicleType.rows[0].max_volume_m3,
        vtvExpirationDate,
        insuranceExpirationDate,
      ],
    );
    if (result.rowCount !== 1) {
      res.status(404).json({ error: "No se encontró una unidad activa." });
      return;
    }
    res.status(200).json({ message: `Unidad ${plate} actualizada.` });
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "23505"
    ) {
      res.status(409).json({ error: `La patente ${plate} ya está registrada en esta flota.` });
      return;
    }
    next(error);
  }
};

export const retireVehicleUnit: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const vehicleId = typeof req.params.vehicleId === "string" ? req.params.vehicleId : "";
  const uuidPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!authenticatedUser || !uuidPattern.test(vehicleId)) {
    res.status(400).json({ error: "La unidad seleccionada no es válida." });
    return;
  }
  try {
    const result = await pool.query(
      `UPDATE vehicles SET is_active = FALSE
       WHERE id = $1 AND tenant_id = $2 AND is_active = TRUE
       RETURNING plate`,
      [vehicleId, authenticatedUser.tenantId],
    );
    if (result.rowCount !== 1) {
      res.status(404).json({ error: "No se encontró una unidad activa." });
      return;
    }
    res.status(200).json({
      message: `La unidad ${result.rows[0].plate} se retiró; su historial se conservó.`,
    });
  } catch (error) {
    next(error);
  }
};

export const restoreVehicleUnit: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const vehicleId = typeof req.params.vehicleId === "string" ? req.params.vehicleId : "";
  const uuidPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!authenticatedUser || !uuidPattern.test(vehicleId)) {
    res.status(400).json({ error: "La unidad seleccionada no es válida." });
    return;
  }
  try {
    const result = await pool.query(
      `UPDATE vehicles v SET is_active = TRUE
       WHERE v.id = $1 AND v.tenant_id = $2 AND v.is_active = FALSE
         AND EXISTS (
           SELECT 1 FROM tenant_vehicle_type_capacities type_capacity
           WHERE type_capacity.tenant_id = v.tenant_id
             AND type_capacity.vehicle_type_key = lower(btrim(v.vehicle_type))
             AND type_capacity.is_active = TRUE
         )
         AND EXISTS (
           SELECT 1 FROM carrier_companies c
           WHERE c.id = v.carrier_id AND c.tenant_id = v.tenant_id AND c.is_active = TRUE
         )
       RETURNING v.plate`,
      [vehicleId, authenticatedUser.tenantId],
    );
    if (result.rowCount !== 1) {
      res.status(404).json({ error: "No se encontró la unidad o su tipo/empresa está retirado." });
      return;
    }
    res.status(200).json({ message: `La unidad ${result.rows[0].plate} volvió a estar activa.` });
  } catch (error) {
    next(error);
  }
};

export const createCarrierCompany: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  const isOwnFleet = req.body?.is_own_fleet;

  if (
    !authenticatedUser ||
    name.length === 0 ||
    name.length > 255 ||
    typeof isOwnFleet !== "boolean"
  ) {
    res.status(400).json({
      error: "Ingresá el nombre y si es transporte propio o empresa transportista.",
    });
    return;
  }

  try {
    const duplicate = await pool.query(
      `SELECT 1 FROM carrier_companies
       WHERE tenant_id = $1 AND lower(btrim(name)) = lower(btrim($2))
       LIMIT 1`,
      [authenticatedUser.tenantId, name],
    );
    if (duplicate.rowCount) {
      res.status(409).json({ error: "Ya existe una empresa con ese nombre." });
      return;
    }
    const inserted = await pool.query<{ id: string }>(
      `INSERT INTO carrier_companies (tenant_id, name, is_own_fleet)
       VALUES ($1, $2, $3)
       RETURNING id`,
      [authenticatedUser.tenantId, name, isOwnFleet],
    );
    res.status(201).json({
      message: isOwnFleet
        ? "Transporte propio creado correctamente."
        : "Empresa de transporte creada correctamente.",
      carrier: { id: inserted.rows[0].id, name, is_own_fleet: isOwnFleet },
    });
  } catch (error) {
    next(error);
  }
};

export const createDriverProfile: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  const dni = typeof req.body?.dni === "string" ? req.body.dni.trim() : "";
  const phone = typeof req.body?.phone === "string" ? req.body.phone.trim() : "";
  const carrierId = req.body?.carrier_id;
  const uuidPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  if (
    !authenticatedUser ||
    name.length === 0 ||
    name.length > 255 ||
    !/^\d{6,12}$/.test(dni) ||
    phone.length > 30 ||
    !/^[0-9+() .-]{6,30}$/.test(phone) ||
    typeof carrierId !== "string" ||
    !uuidPattern.test(carrierId)
  ) {
    res.status(400).json({
      error: "Ingresá nombre, DNI, teléfono y una empresa de transporte válidos.",
    });
    return;
  }

  try {
    const carrier = await pool.query(
      `SELECT 1 FROM carrier_companies
       WHERE id = $1 AND tenant_id = $2 AND is_active = TRUE`,
      [carrierId, authenticatedUser.tenantId],
    );
    if (carrier.rowCount !== 1) {
      res.status(400).json({ error: "La empresa seleccionada no pertenece a esta flota." });
      return;
    }
    const inserted = await pool.query<{ id: string }>(
      `INSERT INTO drivers (tenant_id, carrier_id, name, dni, phone)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [authenticatedUser.tenantId, carrierId, name, dni, phone],
    );
    res.status(201).json({
      message: "Chofer agregado a la flota.",
      driver_id: inserted.rows[0].id,
    });
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "23505"
    ) {
      res.status(409).json({ error: "Ya existe un chofer registrado con ese DNI." });
      return;
    }
    next(error);
  }
};

export const setVehicleDefaultDriver: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const vehicleId = typeof req.params.vehicleId === "string" ? req.params.vehicleId : "";
  const { driver_id: driverId } = req.body ?? {};

  if (
    !authenticatedUser ||
    typeof vehicleId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(vehicleId) ||
    (driverId !== null &&
      (typeof driverId !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(driverId)))
  ) {
    res.status(400).json({ error: "La unidad o el chofer seleccionado no son válidos." });
    return;
  }

  try {
    const vehicle = await pool.query<{
      carrier_id: string | null;
      carrier_is_active: boolean | null;
    }>(
      `SELECT v.carrier_id, c.is_active AS carrier_is_active
       FROM vehicles v
       LEFT JOIN carrier_companies c
         ON c.id = v.carrier_id AND c.tenant_id = v.tenant_id
       WHERE v.id = $1 AND v.tenant_id = $2`,
      [vehicleId, authenticatedUser.tenantId],
    );
    if (vehicle.rowCount !== 1) {
      res.status(404).json({ error: "La unidad no existe o está inactiva." });
      return;
    }

    if (driverId !== null) {
      const driver = await pool.query<{ carrier_id: string | null }>(
        `SELECT d.carrier_id
         FROM users u
         LEFT JOIN drivers d
           ON d.user_id = u.id AND d.tenant_id = u.tenant_id
         LEFT JOIN carrier_companies driver_carrier
           ON driver_carrier.id = d.carrier_id AND driver_carrier.tenant_id = d.tenant_id
         WHERE u.id = $1
           AND u.tenant_id = $2
           AND u.is_active = TRUE
           AND (d.id IS NULL OR (d.is_active = TRUE AND driver_carrier.is_active = TRUE))
           AND (u.role = 'chofer' OR 'chofer' = ANY(u.roles))`,
        [driverId, authenticatedUser.tenantId],
      );
      if (
        driver.rowCount !== 1 ||
        driver.rows[0].carrier_id !== vehicle.rows[0].carrier_id ||
        vehicle.rows[0].carrier_is_active !== true
      ) {
        res.status(400).json({
          error: "El chofer debe pertenecer al mismo transportista que la unidad.",
        });
        return;
      }
    }

    await pool.query(
      `UPDATE vehicles
       SET default_driver_id = $1
       WHERE id = $2 AND tenant_id = $3`,
      [driverId, vehicleId, authenticatedUser.tenantId],
    );
    res.status(200).json({ message: "Chofer predeterminado actualizado." });
  } catch (error) {
    next(error);
  }
};
