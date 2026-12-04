import type { RequestHandler } from "express";
import type { PoolClient } from "pg";
import pool from "../config/db";
import { validateOperationalControlAnswers } from "../services/operationalControls";
import { isDocumentValidOnDate } from "../services/documentValidity";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface VehicleRecord {
  plate: string;
  carrier_company: string | null;
  vehicle_type: string | null;
  max_weight_kg: string | null;
  max_volume_m3: string | null;
  max_pallets: number | null;
  vtv_expiration_date: string | null;
  insurance_expiration_date: string | null;
}

interface DriverRecord {
  full_name: string;
  license_expiration_date: string | null;
}

interface RouteRecord {
  vehicle_id: string | null;
  driver_id: string | null;
  scheduled_date: string;
  occupancy_mode: "kg" | "pallets" | "volume";
}

interface RouteClientRecord {
  client_name: string;
  is_enabled: boolean | null;
  blocked_reasons: string | null;
}

interface RouteWeightRecord {
  total_weight: string;
  total_volume: string;
  total_pallets: string;
}

export const comprehensiveVehicleCheckIn: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const {
    tenant_id: requestedTenantId,
    vehicle_id: vehicleId,
    driver_user_id: driverUserId,
    route_id: routeId,
    carrier_company: carrierCompany,
    plate,
    control_values: controlValues,
    legal_checks: legalChecks,
  } = req.body ?? {};

  if (
    !authenticatedUser ||
    (requestedTenantId !== undefined &&
      requestedTenantId !== authenticatedUser.tenantId) ||
    typeof vehicleId !== "string" ||
    !uuidPattern.test(vehicleId) ||
    typeof driverUserId !== "string" ||
    !uuidPattern.test(driverUserId) ||
    typeof routeId !== "string" ||
    !uuidPattern.test(routeId) ||
    typeof plate !== "string" ||
    plate.trim().length === 0 ||
    plate.trim().length > 20 ||
    (carrierCompany !== undefined &&
      carrierCompany !== null &&
      (typeof carrierCompany !== "string" || carrierCompany.trim().length > 255)) ||
    typeof legalChecks !== "object" ||
    legalChecks === null ||
    typeof legalChecks.vtv !== "boolean" ||
    typeof legalChecks.insurance !== "boolean" ||
    typeof legalChecks.license !== "boolean"
  ) {
    res.status(400).json({
      error: "Faltan datos válidos para el check-in (tenant, vehículo, chofer, ruta o patente).",
    });
    return;
  }

  const tenantId = authenticatedUser.tenantId;
  const normalizedPlate = plate.trim().toUpperCase();
  let clientDb: PoolClient | undefined;
  let transactionStarted = false;

  try {
    clientDb = await pool.connect();
    await clientDb.query("BEGIN");
    transactionStarted = true;

    const controlValidation = await validateOperationalControlAnswers(
      clientDb,
      tenantId,
      "vehicle",
      controlValues,
    );
    if (controlValidation.error) {
      await clientDb.query("ROLLBACK");
      transactionStarted = false;
      res.status(400).json({ error: controlValidation.error });
      return;
    }

    const vehicleResult = await clientDb.query<VehicleRecord>(
      `SELECT v.plate, v.carrier_company, v.vehicle_type,
              COALESCE(type_capacity.max_weight_kg, v.max_weight_kg) AS max_weight_kg,
              COALESCE(type_capacity.max_volume_m3, v.max_volume_m3) AS max_volume_m3,
              COALESCE(type_capacity.max_pallets, 0) AS max_pallets,
              vtv_expiration_date, insurance_expiration_date
       FROM vehicles v
       LEFT JOIN tenant_vehicle_type_capacities type_capacity
         ON type_capacity.tenant_id = v.tenant_id
        AND type_capacity.vehicle_type_key = lower(btrim(v.vehicle_type))
       WHERE v.id = $1 AND v.tenant_id = $2
       FOR UPDATE OF v`,
      [vehicleId, tenantId],
    );
    if (vehicleResult.rowCount !== 1) {
      await clientDb.query("ROLLBACK");
      transactionStarted = false;
      res.status(404).json({ error: "Vehículo no encontrado." });
      return;
    }

    const driverResult = await clientDb.query<DriverRecord>(
      `SELECT full_name, driver_license_expiration_date AS license_expiration_date
       FROM users
       WHERE id = $1 AND tenant_id = $2
         AND (role = 'chofer' OR 'chofer' = ANY(roles))
       FOR UPDATE`,
      [driverUserId, tenantId],
    );
    if (driverResult.rowCount !== 1) {
      await clientDb.query("ROLLBACK");
      transactionStarted = false;
      res.status(404).json({ error: "Chofer no encontrado en esta empresa." });
      return;
    }

    const routeResult = await clientDb.query<RouteRecord>(
      `SELECT vehicle_id, driver_id, scheduled_date::text AS scheduled_date,
              occupancy_mode
       FROM routes
       WHERE id = $1 AND tenant_id = $2
       FOR UPDATE`,
      [routeId, tenantId],
    );
    if (routeResult.rowCount !== 1) {
      await clientDb.query("ROLLBACK");
      transactionStarted = false;
      res.status(404).json({ error: "Hoja de ruta no encontrada en esta empresa." });
      return;
    }

    const vehicle = vehicleResult.rows[0];
    const driver = driverResult.rows[0];
    const route = routeResult.rows[0];
    const blockingErrors: string[] = [];
    const vtvValid = legalChecks.vtv;
    const insuranceValid = legalChecks.insurance;
    const licenseValid = legalChecks.license;

    if (!vtvValid || !insuranceValid || !licenseValid) {
      await clientDb.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({
        error: "Generá el informe de no conformidad y reemplazá los elementos rechazados antes del check-in.",
      });
      return;
    }
    if (!isDocumentValidOnDate(vehicle.vtv_expiration_date, route.scheduled_date)) {
      blockingErrors.push("La VTV no está vigente para la fecha programada del viaje.");
    }
    if (!isDocumentValidOnDate(vehicle.insurance_expiration_date, route.scheduled_date)) {
      blockingErrors.push("El seguro no está vigente para la fecha programada del viaje.");
    }
    if (!isDocumentValidOnDate(driver.license_expiration_date, route.scheduled_date)) {
      blockingErrors.push("La licencia del chofer no está vigente para la fecha programada del viaje.");
    }
    if (blockingErrors.length > 0) {
      await clientDb.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({
        error: "El control documental no puede aprobarse: hay documentos vencidos o sin vencimiento informado.",
        errores_bloqueantes: blockingErrors,
      });
      return;
    }

    const latestNonconformity = await clientDb.query<{
      vehicle_id: string | null;
      driver_user_id: string | null;
      vtv_valid: boolean;
      insurance_valid: boolean;
      license_valid: boolean;
    }>(
      `SELECT vehicle_id, driver_user_id, vtv_valid, insurance_valid, license_valid
       FROM dock_nonconformity_reports
       WHERE tenant_id = $1 AND route_id = $2
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
      [tenantId, routeId],
    );
    if (latestNonconformity.rowCount) {
      const report = latestNonconformity.rows[0];
      if (
        ((!report.vtv_valid || !report.insurance_valid) &&
          vehicleId === (report.vehicle_id ?? route.vehicle_id)) ||
        (!report.license_valid &&
          driverUserId === (report.driver_user_id ?? route.driver_id))
      ) {
        await clientDb.query("ROLLBACK");
        transactionStarted = false;
        res.status(409).json({
          error: "La unidad o el chofer rechazados en el informe siguen asignados a la hoja de ruta.",
        });
        return;
      }
    }

    if (vehicle.plate.trim().toUpperCase() !== normalizedPlate) {
      blockingErrors.push("VEHÍCULO BLOQUEADO: La patente no coincide con el vehículo registrado.");
    }
    if (route.vehicle_id && route.vehicle_id !== vehicleId) {
      blockingErrors.push("RUTA BLOQUEADA: La ruta tiene asignado otro vehículo.");
    }
    if (route.driver_id && route.driver_id !== driverUserId) {
      blockingErrors.push("RUTA BLOQUEADA: La ruta tiene asignado otro chofer.");
    }

    const weightResult = await clientDb.query<RouteWeightRecord>(
      `SELECT COALESCE(SUM(weight_kg), 0)::text AS total_weight,
              COALESCE(SUM(volume_m3), 0)::text AS total_volume,
              COALESCE(SUM(pallets_count), 0)::text AS total_pallets
       FROM remitos
       WHERE route_id = $1 AND tenant_id = $2`,
      [routeId, tenantId],
    );
    const totalCargoWeight = Number(weightResult.rows[0].total_weight);
    const totalCargoVolume = Number(weightResult.rows[0].total_volume);
    const totalCargoPallets = Number(weightResult.rows[0].total_pallets);
    const maxVehicleWeight =
      vehicle.max_weight_kg === null ? 0 : Number(vehicle.max_weight_kg);
    const maxVehicleVolume =
      vehicle.max_volume_m3 === null ? 0 : Number(vehicle.max_volume_m3);

    if (
      !Number.isFinite(totalCargoWeight) ||
      !Number.isFinite(maxVehicleWeight) ||
      !Number.isFinite(totalCargoVolume) ||
      !Number.isFinite(maxVehicleVolume)
      || !Number.isFinite(totalCargoPallets)
    ) {
      throw new Error("No se pudo calcular el peso, volumen o capacidad del vehículo.");
    }

    if (route.occupancy_mode === "kg") {
      if (maxVehicleWeight <= 0) {
        blockingErrors.push(
          "CAPACIDAD DE PESO NO CONFIGURADA: El vehículo debe tener un límite máximo válido en kg.",
        );
      } else if (totalCargoWeight > maxVehicleWeight) {
        blockingErrors.push(
          `EXCESO DE PESO EN UNIDAD: La carga total (${totalCargoWeight} kg) supera el límite máximo permitido para el vehículo tipo ${vehicle.vehicle_type ?? "sin especificar"} (${maxVehicleWeight} kg).`,
        );
      }
    } else if (route.occupancy_mode === "volume") {
      if (maxVehicleVolume <= 0) {
        blockingErrors.push(
          "CAPACIDAD DE VOLUMEN NO CONFIGURADA: La unidad debe tener un límite máximo válido en m³.",
        );
      } else if (totalCargoVolume > maxVehicleVolume) {
        blockingErrors.push(
          `EXCESO DE VOLUMEN EN UNIDAD: La carga total (${totalCargoVolume} m³) supera el límite máximo del vehículo (${maxVehicleVolume} m³).`,
        );
      }
    } else if (vehicle.max_pallets === null || vehicle.max_pallets <= 0) {
      blockingErrors.push(
        "CAPACIDAD DE PALLETS NO CONFIGURADA: El tipo de camión debe tener un límite válido de pallets.",
      );
    } else if (totalCargoPallets > vehicle.max_pallets) {
      blockingErrors.push(
        `EXCESO DE PALLETS EN UNIDAD: La carga total (${totalCargoPallets} pallets) supera el límite del tipo de camión (${vehicle.max_pallets} pallets).`,
      );
    }

    const routeClientsResult = await clientDb.query<RouteClientRecord>(
      `SELECT r.client_name,
              COALESCE(bool_or(c.id IS NOT NULL AND COALESCE(c.is_portal_enabled, FALSE)), FALSE) AS is_enabled,
              string_agg(DISTINCT c.blocked_reason, '; ')
                FILTER (WHERE c.blocked_reason IS NOT NULL) AS blocked_reasons
       FROM remitos r
       LEFT JOIN clients c
         ON c.tenant_id = r.tenant_id
        AND lower(btrim(c.client_name)) = lower(btrim(r.client_name))
       WHERE r.route_id = $1 AND r.tenant_id = $2
       GROUP BY r.client_name
       ORDER BY r.client_name`,
      [routeId, tenantId],
    );

    if (routeClientsResult.rowCount === 0) {
      blockingErrors.push("RUTA BLOQUEADA: No tiene remitos asignados para inspeccionar.");
    }
    for (const routeClient of routeClientsResult.rows) {
      if (!routeClient.is_enabled) {
        const reason = routeClient.blocked_reasons
          ? ` Motivo: ${routeClient.blocked_reasons}`
          : "";
        blockingErrors.push(
          `CLIENTE INHABILITADO: ${routeClient.client_name} no está habilitado para despachos en el portal.${reason}`,
        );
      }
    }

    if (authenticatedUser.userId) {
      const inspector = await clientDb.query(
        "SELECT 1 FROM users WHERE id = $1 AND tenant_id = $2",
        [authenticatedUser.userId, tenantId],
      );
      if (inspector.rowCount !== 1) {
        await clientDb.query("ROLLBACK");
        transactionStarted = false;
        res.status(403).json({ error: "El usuario inspector del token no pertenece a esta empresa." });
        return;
      }
    }

    const carrier =
      typeof carrierCompany === "string" && carrierCompany.trim()
        ? carrierCompany.trim()
        : vehicle.carrier_company ?? "Flota Propia";
    const overallStatus =
      blockingErrors.length === 0 ? "aprobado" : "bloqueado_operativo";

    const inspection = await clientDb.query<{ id: string }>(
      `INSERT INTO vehicle_inspections
        (tenant_id, vehicle_id, route_id, inspector_user_id, carrier_company, plate,
         vtv_expiration_date, insurance_expiration_date, license_expiration_date,
         is_vtv_valid, is_insurance_valid,
         is_license_valid, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       RETURNING id`,
      [
        tenantId,
        vehicleId,
        routeId,
        authenticatedUser.userId ?? null,
        carrier,
        normalizedPlate,
        vehicle.vtv_expiration_date,
        vehicle.insurance_expiration_date,
        driver.license_expiration_date,
        vtvValid,
        insuranceValid,
        licenseValid,
        overallStatus,
      ],
    );
    for (const answer of controlValidation.answers) {
      await clientDb.query(
        `INSERT INTO vehicle_inspection_items
          (inspection_id, control_definition_id, value, is_compliant)
         VALUES ($1, $2, $3, $4)`,
        [
          inspection.rows[0]?.id,
          answer.definition.id,
          answer.value,
          answer.definition.value_type === "boolean" ? answer.value === "true" : null,
        ],
      );
    }

    await clientDb.query("COMMIT");
    transactionStarted = false;

    if (blockingErrors.length > 0) {
      res.status(422).json({
        success: false,
        message: "DESPACHO RECHAZADO EN ANDÉN: Existen incumplimientos documentales u operativos.",
        errores_bloqueantes: blockingErrors,
        peso_total_carga: totalCargoWeight,
        peso_maximo_vehiculo: maxVehicleWeight,
        volumen_total_carga: totalCargoVolume,
        volumen_maximo_vehiculo: maxVehicleVolume,
      });
      return;
    }

    res.status(200).json({
      success: true,
      message: "Check-in integral aprobado. Vehículo, chofer y clientes habilitados. Salida habilitada.",
      peso_total_carga: totalCargoWeight,
      peso_maximo_vehiculo: maxVehicleWeight,
      volumen_total_carga: totalCargoVolume,
      volumen_maximo_vehiculo: maxVehicleVolume,
      status: overallStatus,
    });
  } catch (error) {
    if (transactionStarted && clientDb) {
      try {
        await clientDb.query("ROLLBACK");
      } catch (rollbackError) {
        next(rollbackError);
        return;
      }
    }
    next(error);
  } finally {
    clientDb?.release();
  }
};
