import { randomUUID } from "node:crypto";
import type { RequestHandler } from "express";
import type { PoolClient } from "pg";
import QRCode from "qrcode";
import pool from "../config/db";
import { isDocumentValidOnDate } from "../services/documentValidity";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const maximumRemitosPerRoute = 500;

interface VehicleDocuments {
  vtv_expiration_date: string | null;
  insurance_expiration_date: string | null;
  max_weight_kg: string | null;
  max_volume_m3: string | null;
  max_pallets: number | null;
  vehicle_type_active: boolean | null;
}

interface DriverDocuments {
  license_expiration_date: string | null;
}

interface VehicleCarrier {
  carrier_id: string | null;
  carrier_name: string | null;
  carrier_is_active: boolean | null;
}

function isOptionalUuid(value: unknown): value is string | null | undefined {
  return value === undefined || value === null || (typeof value === "string" && uuidPattern.test(value));
}

function isValidDate(value: unknown): value is string {
  if (typeof value !== "string" || !datePattern.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

async function generateRouteCode(
  client: PoolClient,
  tenantId: string,
): Promise<string> {
  const result = await client.query<{ count: string }>(
    "SELECT COUNT(*)::text AS count FROM routes WHERE tenant_id = $1",
    [tenantId],
  );
  let nextNumber = Number(result.rows[0].count) + 1;
  let routeCode = "";
  do {
    routeCode = `RUTA-${String(nextNumber).padStart(6, "0")}`;
    const existing = await client.query(
      "SELECT 1 FROM routes WHERE tenant_id = $1 AND route_code = $2",
      [tenantId, routeCode],
    );
    if (existing.rowCount === 0) return routeCode;
    nextNumber++;
  } while (true);
}

export const createRouteWithQR: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const {
    tenant_id: requestedTenantId,
    route_code: rawRouteCode,
    vehicle_id: vehicleId,
    driver_id: driverId,
    scheduled_date: scheduledDate,
    scheduled_time: scheduledTime,
    origin_warehouse_id: originWarehouseId,
    carrier_id: carrierId,
    carrier_company: carrierCompany,
    occupancy_mode: occupancyMode = "volume",
    remito_ids: rawRemitoIds,
  } = req.body ?? {};
  const routeCode =
    typeof rawRouteCode === "string" ? rawRouteCode.trim() : undefined;
  const remitoIds = rawRemitoIds === undefined ? [] : rawRemitoIds;

  if (
    !authenticatedUser ||
    (requestedTenantId !== undefined && requestedTenantId !== authenticatedUser.tenantId) ||
    (rawRouteCode !== undefined && typeof rawRouteCode !== "string") ||
    (routeCode !== undefined && (routeCode.length === 0 || routeCode.length > 100)) ||
    typeof vehicleId !== "string" ||
    !uuidPattern.test(vehicleId) ||
    typeof driverId !== "string" ||
    !uuidPattern.test(driverId) ||
    !isOptionalUuid(vehicleId) ||
    !isOptionalUuid(driverId) ||
    !isOptionalUuid(originWarehouseId) ||
    !isOptionalUuid(carrierId) ||
    !isValidDate(scheduledDate) ||
    typeof scheduledTime !== "string" ||
    !timePattern.test(scheduledTime) ||
    !["kg", "pallets", "volume"].includes(occupancyMode) ||
    (carrierCompany !== undefined &&
      carrierCompany !== null &&
      (typeof carrierCompany !== "string" || carrierCompany.trim().length > 255)) ||
    !Array.isArray(remitoIds) ||
    remitoIds.length !== 0
  ) {
    res.status(400).json({
      error:
        "Datos inválidos. Se requieren unidad, chofer, fecha y hora válidas; la ruta debe crearse vacía y asignar remitos después.",
    });
    return;
  }

  const tenantId = authenticatedUser.tenantId;
  const normalizedCarrierCompany =
    typeof carrierCompany === "string" && carrierCompany.trim()
      ? carrierCompany.trim()
      : null;
  const qrCodeToken = `ROUTE-${randomUUID()}`;

  let qrImage: string;
  try {
    qrImage = await QRCode.toDataURL(qrCodeToken);
  } catch (error) {
    next(error);
    return;
  }

  let client;
  let transactionStarted = false;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    transactionStarted = true;

    const tenantLock = await client.query(
      "SELECT id FROM tenants WHERE id = $1 FOR UPDATE",
      [tenantId],
    );
    if (tenantLock.rowCount !== 1) {
      throw new Error("No se encontró la empresa asociada al usuario autenticado.");
    }
    const normalizedRouteCode =
      routeCode ?? (await generateRouteCode(client, tenantId));
    const blockingErrors: string[] = [];
    let routeCarrierId = carrierId ?? null;
    let routeCarrierName = normalizedCarrierCompany;
    let maxWeightCapacity = 0;
    let maxVolumeCapacity = 0;
    let maxPalletsCapacity = 0;

    if (vehicleId) {
      const vehicle = await client.query<VehicleDocuments & VehicleCarrier>(
        `SELECT v.vtv_expiration_date::text,
                v.insurance_expiration_date::text,
                COALESCE(type_capacity.max_weight_kg, v.max_weight_kg)::text
                  AS max_weight_kg,
                COALESCE(type_capacity.max_volume_m3, v.max_volume_m3)::text
                  AS max_volume_m3,
                COALESCE(type_capacity.max_pallets, 0) AS max_pallets,
                type_capacity.is_active AS vehicle_type_active,
                v.carrier_id,
                c.name AS carrier_name,
                c.is_active AS carrier_is_active
         FROM vehicles v
         LEFT JOIN tenant_vehicle_type_capacities type_capacity
           ON type_capacity.tenant_id = v.tenant_id
          AND type_capacity.vehicle_type_key = lower(btrim(v.vehicle_type))
         LEFT JOIN carrier_companies c
           ON c.id = v.carrier_id AND c.tenant_id = v.tenant_id
         WHERE v.id = $1 AND v.tenant_id = $2 AND v.is_active = TRUE
         FOR UPDATE OF v`,
        [vehicleId, tenantId],
      );
      if (vehicle.rowCount !== 1) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        res.status(400).json({ error: "El vehículo no existe, está inactivo o no pertenece a tu empresa." });
        return;
      }

      const documents = vehicle.rows[0];
      if (documents.vehicle_type_active !== true) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        res.status(409).json({ error: "El tipo de camión fue eliminado o está retirado del catálogo y no se puede usar en una ruta nueva." });
        return;
      }
      if (documents.carrier_id && documents.carrier_is_active !== true) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        res.status(409).json({ error: "La empresa transportista está retirada y no se puede usar en una ruta nueva." });
        return;
      }
      maxWeightCapacity = Number(documents.max_weight_kg ?? 0);
      maxVolumeCapacity = Number(documents.max_volume_m3 ?? 0);
      maxPalletsCapacity = Number(documents.max_pallets ?? 0);
      const selectedOccupancyCapacity = occupancyMode === "kg"
        ? maxWeightCapacity
        : occupancyMode === "pallets"
          ? maxPalletsCapacity
          : maxVolumeCapacity;
      if (
        !Number.isFinite(selectedOccupancyCapacity) ||
        selectedOccupancyCapacity <= 0
      ) {
        blockingErrors.push(
          occupancyMode === "kg"
            ? "La unidad debe tener una capacidad máxima válida en kg."
            : occupancyMode === "pallets"
              ? "El tipo de camión debe tener una capacidad máxima válida de pallets."
              : "La unidad debe tener una capacidad máxima válida en m³.",
        );
      }
      if (!isDocumentValidOnDate(documents.vtv_expiration_date, scheduledDate)) {
        blockingErrors.push("La VTV del vehículo no estará vigente para la fecha programada del viaje.");
      }
      if (
        !isDocumentValidOnDate(documents.insurance_expiration_date, scheduledDate)
      ) {
        blockingErrors.push("El seguro del vehículo no estará vigente para la fecha programada del viaje.");
      }
      if (carrierId && documents.carrier_id && documents.carrier_id !== carrierId) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        res.status(400).json({ error: "El transportista indicado no coincide con el asignado al vehículo." });
        return;
      }
      routeCarrierId ??= documents.carrier_id;
      routeCarrierName ??= documents.carrier_name;
    }

    if (driverId) {
      const driver = await client.query<DriverDocuments>(
        `SELECT COALESCE(
                  profile.license_expiration,
                  app_user.driver_license_expiration_date
                )::text AS license_expiration_date
         FROM users app_user
         LEFT JOIN drivers profile
           ON profile.user_id = app_user.id
          AND profile.tenant_id = app_user.tenant_id
         LEFT JOIN carrier_companies driver_carrier
           ON driver_carrier.id = profile.carrier_id
          AND driver_carrier.tenant_id = profile.tenant_id
         WHERE app_user.id = $1
           AND app_user.tenant_id = $2
           AND (
             app_user.role = 'chofer'
             OR 'chofer' = ANY(app_user.roles)
           )
           AND app_user.is_active = TRUE
           AND (profile.id IS NULL OR (profile.is_active = TRUE AND driver_carrier.is_active = TRUE))
         FOR UPDATE OF app_user`,
        [driverId, tenantId],
      );
      if (driver.rowCount !== 1) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        res.status(400).json({ error: "El chofer no existe o no pertenece a tu empresa." });
        return;
      }

      const licenseExpirationDate = driver.rows[0].license_expiration_date;
      if (!isDocumentValidOnDate(licenseExpirationDate, scheduledDate)) {
        blockingErrors.push("La licencia del chofer no estará vigente para la fecha programada del viaje.");
      }
    }

    if (originWarehouseId) {
      const warehouse = await client.query(
        "SELECT 1 FROM tenant_warehouses WHERE id = $1 AND tenant_id = $2",
        [originWarehouseId, tenantId],
      );
      if (warehouse.rowCount !== 1) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        res.status(400).json({ error: "El depósito de origen no existe o no pertenece a tu empresa." });
        return;
      }
    }

    if (carrierId) {
      const carrier = await client.query<{ name: string }>(
        "SELECT name FROM carrier_companies WHERE id = $1 AND tenant_id = $2 AND is_active = TRUE",
        [carrierId, tenantId],
      );
      if (carrier.rowCount !== 1) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        res.status(400).json({ error: "El transportista no existe o no pertenece a tu empresa." });
        return;
      }
      routeCarrierName ??= carrier.rows[0].name;
    }

    if (routeCarrierId && !carrierId) {
      const carrier = await client.query<{ name: string }>(
        "SELECT name FROM carrier_companies WHERE id = $1 AND tenant_id = $2 AND is_active = TRUE",
        [routeCarrierId, tenantId],
      );
      if (carrier.rowCount !== 1) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        res.status(400).json({ error: "El transportista asociado al vehículo no pertenece a tu empresa." });
        return;
      }
      routeCarrierName ??= carrier.rows[0].name;
    }

    if (blockingErrors.length > 0) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(422).json({
        error: "No se puede crear la hoja de ruta por vencimientos documentales o capacidades sin configurar.",
        errores_bloqueantes: blockingErrors,
      });
      return;
    }

    const routeResult = await client.query<{ id: string }>(
      `INSERT INTO routes
        (tenant_id, route_code, vehicle_id, driver_id, scheduled_date, scheduled_time,
         origin_warehouse_id, carrier_id, carrier_company, occupancy_mode, qr_code_token, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'planificada')
       RETURNING id`,
      [
        tenantId,
        normalizedRouteCode,
        vehicleId ?? null,
        driverId ?? null,
        scheduledDate,
        scheduledTime,
        originWarehouseId ?? null,
        routeCarrierId,
        routeCarrierName,
        occupancyMode,
        qrCodeToken,
      ],
    );
    const routeId = routeResult.rows[0].id;
    await client.query(
      `INSERT INTO route_status_events
        (tenant_id, route_id, from_status, to_status, changed_by, reason)
       VALUES ($1, $2, NULL, 'planificada', $3, 'Hoja de ruta creada.')`,
      [tenantId, routeId, authenticatedUser.userId ?? null],
    );

    await client.query("COMMIT");
    transactionStarted = false;

    res.status(201).json({
      message: "Hoja de ruta vacía creada con éxito.",
      route_id: routeId,
      route_code: normalizedRouteCode,
      scheduled_date: scheduledDate,
      scheduled_time: scheduledTime,
      occupancy_mode: occupancyMode,
      capacidad_maxima_kg: maxWeightCapacity,
      capacidad_maxima_m3: maxVolumeCapacity,
      capacidad_maxima_pallets: maxPalletsCapacity,
      qr_code_token: qrCodeToken,
      qr_image: qrImage,
      remitos_asignados: 0,
    });
  } catch (error) {
    if (client && transactionStarted) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        next(rollbackError);
        return;
      }
    }
    next(error);
  } finally {
    client?.release();
  }
};

export const assignRemitosToRoute: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const routeId = req.params.routeId;
  const remitoIds = req.body?.remito_ids;
  const lastMinute = req.body?.last_minute ?? false;
  if (
    !authenticatedUser ||
    typeof routeId !== "string" ||
    !uuidPattern.test(routeId) ||
    typeof lastMinute !== "boolean" ||
    !Array.isArray(remitoIds) ||
    remitoIds.length === 0 ||
    remitoIds.length > maximumRemitosPerRoute ||
    !remitoIds.every((id: unknown) => typeof id === "string" && uuidPattern.test(id)) ||
    new Set(remitoIds).size !== remitoIds.length
  ) {
    res.status(400).json({
      error: "Se requieren una hoja de ruta válida y remitos únicos para asignar.",
    });
    return;
  }

  const tenantId = authenticatedUser.tenantId;
  let client: PoolClient | undefined;
  let transactionStarted = false;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    transactionStarted = true;
    const route = await client.query<{
      vehicle_id: string;
      status: string;
      occupancy_mode: "kg" | "pallets" | "volume";
    }>(
      `SELECT vehicle_id, status, occupancy_mode
       FROM routes
       WHERE id = $1 AND tenant_id = $2
       FOR UPDATE`,
      [routeId, tenantId],
    );
    if (route.rowCount !== 1) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(404).json({ error: "Hoja de ruta no encontrada en esta empresa." });
      return;
    }
    const allowedRouteStatuses = lastMinute
      ? ["planificada", "en_curso"]
      : ["planificada"];
    if (!allowedRouteStatuses.includes(route.rows[0].status)) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({
        error: lastMinute
          ? "Solo se pueden agregar pedidos de última hora a rutas abiertas."
          : "Solo se pueden asignar remitos a rutas planificadas.",
      });
      return;
    }

    const vehicle = await client.query<{
      max_weight_kg: string | null;
      max_volume_m3: string | null;
      max_pallets: number | null;
    }>(
      `SELECT COALESCE(type_capacity.max_weight_kg, v.max_weight_kg)::text
                AS max_weight_kg,
              COALESCE(type_capacity.max_volume_m3, v.max_volume_m3)::text
                AS max_volume_m3,
              type_capacity.max_pallets
       FROM vehicles v
       LEFT JOIN tenant_vehicle_type_capacities type_capacity
         ON type_capacity.tenant_id = v.tenant_id
        AND type_capacity.vehicle_type_key = lower(btrim(v.vehicle_type))
       WHERE v.id = $1 AND v.tenant_id = $2 AND v.is_active = TRUE
       FOR UPDATE OF v`,
      [route.rows[0].vehicle_id, tenantId],
    );
    if (vehicle.rowCount !== 1) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(422).json({
        error: "No se pueden asignar remitos: no se encontró una unidad activa para esta ruta.",
      });
      return;
    }
    const occupancyMode = route.rows[0].occupancy_mode;
    const maximumWeight = Number(vehicle.rows[0].max_weight_kg);

    const selectedRemitos = await client.query<{
      id: string;
      weight_kg: string | null;
      volume_m3: string | null;
      pallets_count: number;
    }>(
      `SELECT id, weight_kg::text, volume_m3::text, pallets_count
       FROM remitos
       WHERE id = ANY($1::uuid[])
         AND tenant_id = $2
         AND route_id IS NULL
         AND status = 'pendiente'
       ORDER BY id
       FOR UPDATE`,
      [remitoIds, tenantId],
    );
    if (selectedRemitos.rowCount !== remitoIds.length) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({
        error: "Uno o más remitos no existen, ya están asignados o no pertenecen a tu empresa.",
      });
      return;
    }

    const existingLoad = await client.query<{
      total_weight_kg: string;
      total_volume_m3: string;
      total_pallets: string;
      has_missing_weight: boolean;
    }>(
      `SELECT COALESCE(SUM(weight_kg), 0)::text AS total_weight_kg,
              COALESCE(SUM(volume_m3), 0)::text AS total_volume_m3,
              COALESCE(SUM(pallets_count), 0)::text AS total_pallets,
              BOOL_OR(weight_kg IS NULL) AS has_missing_weight
       FROM remitos
       WHERE route_id = $1 AND tenant_id = $2`,
      [routeId, tenantId],
    );
    const existingWeight = Number(existingLoad.rows[0].total_weight_kg);
    const selectedWeight = selectedRemitos.rows.reduce(
      (sum, remito) => sum + Number(remito.weight_kg),
      0,
    );
    const totalWeight = existingWeight + selectedWeight;
    const existingVolume = Number(existingLoad.rows[0].total_volume_m3);
    const selectedVolume = selectedRemitos.rows.reduce(
      (sum, remito) => sum + Number(remito.volume_m3 ?? 0),
      0,
    );
    const totalVolume = existingVolume + selectedVolume;
    const existingPallets = Number(existingLoad.rows[0].total_pallets);
    const selectedPallets = selectedRemitos.rows.reduce(
      (sum, remito) => sum + remito.pallets_count,
      0,
    );
    const totalPallets = existingPallets + selectedPallets;
    const selectedOccupancy = occupancyMode === "kg"
      ? totalWeight
      : occupancyMode === "pallets"
        ? totalPallets
        : totalVolume;
    const occupancyCapacity = occupancyMode === "kg"
      ? maximumWeight
      : occupancyMode === "pallets"
        ? Number(vehicle.rows[0]?.max_pallets)
        : Number(vehicle.rows[0]?.max_volume_m3);
    const occupancyLabel = occupancyMode === "kg"
      ? "kg"
      : occupancyMode === "pallets"
        ? "pallets"
        : "m³";
    const hasMissingSelectedMeasure = occupancyMode === "kg"
      ? selectedRemitos.rows.some((remito) => remito.weight_kg === null) ||
        existingLoad.rows[0].has_missing_weight
      : occupancyMode === "volume"
        ? selectedRemitos.rows.some((remito) => remito.volume_m3 === null)
        : false;
    if (hasMissingSelectedMeasure) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(422).json({
        error: occupancyMode === "kg"
          ? "Todos los remitos de la ruta deben tener el peso informado para controlar la capacidad en kg."
          : "Todos los remitos seleccionados deben tener el volumen informado para controlar la capacidad en m³.",
      });
      return;
    }
    if (
      !Number.isFinite(occupancyCapacity) ||
      occupancyCapacity <= 0
    ) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(422).json({
        error: occupancyMode === "kg"
          ? "No se pueden asignar remitos: la unidad no tiene un peso máximo válido configurado."
          : occupancyMode === "pallets"
            ? "No se pueden asignar remitos: el tipo de camión no tiene una capacidad válida de pallets configurada."
            : "No se pueden asignar remitos: la unidad no tiene una capacidad válida en m³ configurada.",
      });
      return;
    }
    if (selectedOccupancy > occupancyCapacity) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(422).json({
        error: `La ocupación total sería de ${selectedOccupancy.toFixed(2)} ${occupancyLabel} y supera la capacidad de ${occupancyCapacity.toFixed(2)} ${occupancyLabel}.`,
        ocupacion_total: selectedOccupancy,
        capacidad_maxima_ocupacion: occupancyCapacity,
        occupancy_mode: occupancyMode,
      });
      return;
    }

    const assigned = await client.query(
      `UPDATE remitos
       SET route_id = $1,
           status = 'asignado',
           route_urgent = $4,
           stop_order = COALESCE(
             (SELECT MAX(existing.stop_order)
              FROM remitos existing
              WHERE existing.route_id = $1 AND existing.tenant_id = $3),
             0
           ) + selected.position
       FROM unnest($2::uuid[]) WITH ORDINALITY AS selected(id, position)
       WHERE remitos.id = selected.id
         AND remitos.tenant_id = $3
         AND remitos.route_id IS NULL
         AND remitos.status = 'pendiente'
       RETURNING remitos.id`,
      [routeId, remitoIds, tenantId, lastMinute],
    );
    if (assigned.rowCount !== remitoIds.length) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({
        error: "Uno o más remitos dejaron de estar disponibles. Actualizá la lista e intentá nuevamente.",
      });
      return;
    }
    await client.query("COMMIT");
    transactionStarted = false;
    res.status(200).json({
      message: lastMinute
        ? "Pedido de última hora agregado a la ruta. La capacidad total fue validada."
        : "Remitos asignados a la hoja de ruta.",
      remitos_asignados: remitoIds.length,
      peso_total_kg: totalWeight,
      capacidad_maxima_kg: maximumWeight,
      volumen_total_m3: totalVolume,
      capacidad_maxima_m3: Number(vehicle.rows[0].max_volume_m3 ?? 0),
      pallets_total: totalPallets,
      capacidad_maxima_pallets: Number(vehicle.rows[0].max_pallets ?? 0),
      occupancy_mode: occupancyMode,
      control_capacidad_omitido: false,
    });
  } catch (error) {
    if (transactionStarted && client) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        next(rollbackError);
        return;
      }
    }
    next(error);
  } finally {
    client?.release();
  }
};
