import type { RequestHandler } from "express";
import type { PoolClient } from "pg";
import pool from "../config/db";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface RouteAssignment {
  vehicle_id: string;
  driver_id: string;
  status: string;
  occupancy_mode: "kg" | "pallets" | "volume";
  scheduled_date: string;
}

export const createDockNonconformityReport: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const {
    route_id: routeId,
    legal_checks: legalChecks,
    comments,
  } = req.body ?? {};

  if (
    !authenticatedUser?.userId ||
    typeof routeId !== "string" ||
    !uuidPattern.test(routeId) ||
    typeof legalChecks !== "object" ||
    legalChecks === null ||
    typeof legalChecks.vtv !== "boolean" ||
    typeof legalChecks.insurance !== "boolean" ||
    typeof legalChecks.license !== "boolean" ||
    (legalChecks.vtv && legalChecks.insurance && legalChecks.license) ||
    typeof comments !== "string" ||
    comments.trim().length === 0 ||
    comments.trim().length > 4000
  ) {
    res.status(400).json({
      error: "Completá los tres controles legales, indicá al menos un incumplimiento y explicá el motivo.",
    });
    return;
  }

  let client: PoolClient | undefined;
  let transactionStarted = false;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    transactionStarted = true;

    const route = await client.query<{
      status: string;
      vehicle_id: string;
      driver_id: string;
      plate: string;
      driver_name: string;
      scheduled_date: string;
      carrier_id: string | null;
      carrier_company: string | null;
    }>(
      `SELECT r.status, r.scheduled_date::text AS scheduled_date,
              v.id AS vehicle_id, driver.id AS driver_id,
              v.plate, driver.full_name AS driver_name,
              COALESCE(r.carrier_id, v.carrier_id) AS carrier_id,
              COALESCE(carrier.name, r.carrier_company,
                       v.carrier_company, 'Flota Propia') AS carrier_company
       FROM routes r
       JOIN vehicles v ON v.id = r.vehicle_id AND v.tenant_id = r.tenant_id
       JOIN users driver ON driver.id = r.driver_id AND driver.tenant_id = r.tenant_id
       LEFT JOIN carrier_companies carrier
         ON carrier.id = COALESCE(r.carrier_id, v.carrier_id)
        AND carrier.tenant_id = v.tenant_id
       WHERE r.id = $1 AND r.tenant_id = $2
       FOR UPDATE OF r`,
      [routeId, authenticatedUser.tenantId],
    );
    if (route.rowCount !== 1) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(404).json({ error: "No se encontró la hoja de ruta con unidad y chofer asignados." });
      return;
    }
    if (!["planificada", "en_curso"].includes(route.rows[0].status)) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({
        error: "Solo se pueden registrar no conformidades de rutas pendientes o en despacho.",
      });
      return;
    }
    const deliveredRemitos = await client.query(
      `SELECT 1 FROM remitos
       WHERE tenant_id = $1 AND route_id = $2
         AND status IN ('entregado', 'parcial')
       LIMIT 1`,
      [authenticatedUser.tenantId, routeId],
    );
    if (deliveredRemitos.rowCount) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({
        error: "No se puede reemplazar la asignación después de confirmar entregas de la ruta.",
      });
      return;
    }

    const report = await client.query<{ id: string; created_at: string }>(
      `INSERT INTO dock_nonconformity_reports
         (tenant_id, route_id, vehicle_id, driver_user_id, plate, driver_name,
          carrier_id, carrier_company, vtv_valid, insurance_valid, license_valid,
          comments, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       RETURNING id, created_at`,
      [
        authenticatedUser.tenantId,
        routeId,
        route.rows[0].vehicle_id,
        route.rows[0].driver_id,
        route.rows[0].plate,
        route.rows[0].driver_name,
        route.rows[0].carrier_id,
        route.rows[0].carrier_company,
        legalChecks.vtv,
        legalChecks.insurance,
        legalChecks.license,
        comments.trim(),
        authenticatedUser.userId,
      ],
    );

    await client.query(
      `UPDATE dispatch_audits
       SET status = 'rechazado',
           observations = CONCAT_WS(' | ', NULLIF(observations, ''),
             'Salida rechazada por no conformidad legal; nueva asignación requerida.')
       WHERE tenant_id = $1 AND route_id = $2 AND status <> 'rechazado'`,
      [authenticatedUser.tenantId, routeId],
    );
    await client.query(
      `UPDATE routes
       SET status = 'planificada'
       WHERE id = $1 AND tenant_id = $2 AND status = 'en_curso'`,
      [routeId, authenticatedUser.tenantId],
    );

    await client.query("COMMIT");
    transactionStarted = false;
    res.status(201).json({
      success: true,
      report_id: report.rows[0].id,
      created_at: report.rows[0].created_at,
      message: "Informe de no conformidad guardado. Reemplazá los elementos rechazados para continuar.",
    });
  } catch (error) {
    if (transactionStarted && client) await client.query("ROLLBACK");
    next(error);
  } finally {
    client?.release();
  }
};

export const listDockNonconformityReports: RequestHandler = async (_req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  if (!authenticatedUser?.tenantId) {
    res.status(401).json({ error: "Se requiere autenticación." });
    return;
  }

  try {
    const result = await pool.query(
      `SELECT report.id,
              report.route_id,
              route.route_code,
              report.carrier_id,
              COALESCE(
                NULLIF(report.carrier_company, ''),
                carrier.name,
                vehicle.carrier_company,
                'Flota Propia'
              ) AS carrier_company,
              report.vehicle_id,
              report.plate,
              report.driver_user_id,
              report.driver_name,
              report.vtv_valid,
              report.insurance_valid,
              report.license_valid,
              report.comments,
              report.created_at,
              inspector.full_name AS created_by_name
       FROM dock_nonconformity_reports report
       JOIN routes route
         ON route.id = report.route_id AND route.tenant_id = report.tenant_id
       LEFT JOIN vehicles vehicle
         ON vehicle.id = report.vehicle_id AND vehicle.tenant_id = report.tenant_id
       LEFT JOIN carrier_companies carrier
         ON carrier.id = COALESCE(report.carrier_id, vehicle.carrier_id)
        AND carrier.tenant_id = report.tenant_id
       LEFT JOIN users inspector
         ON inspector.id = report.created_by AND inspector.tenant_id = report.tenant_id
       WHERE report.tenant_id = $1
       ORDER BY report.created_at DESC, report.id DESC
       LIMIT 500`,
      [authenticatedUser.tenantId],
    );
    res.status(200).json({ reports: result.rows });
  } catch (error) {
    next(error);
  }
};

export const replaceDockRouteAssignment: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const routeId = typeof req.params.routeId === "string" ? req.params.routeId : "";
  const vehicleId = req.body?.vehicle_id;
  const driverId = req.body?.driver_user_id;
  const requestedOccupancyMode = req.body?.occupancy_mode;

  if (
    !authenticatedUser?.userId ||
    !uuidPattern.test(routeId) ||
    typeof vehicleId !== "string" ||
    !uuidPattern.test(vehicleId) ||
    typeof driverId !== "string" ||
    !uuidPattern.test(driverId) ||
    (requestedOccupancyMode !== undefined &&
      !["kg", "pallets", "volume"].includes(requestedOccupancyMode))
  ) {
    res.status(400).json({ error: "Seleccioná una hoja de ruta, unidad y chofer válidos." });
    return;
  }

  let client: PoolClient | undefined;
  let transactionStarted = false;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    transactionStarted = true;

    const route = await client.query<RouteAssignment>(
      `SELECT vehicle_id, driver_id, status, occupancy_mode,
              scheduled_date::text AS scheduled_date
       FROM routes
       WHERE id = $1 AND tenant_id = $2
       FOR UPDATE`,
      [routeId, authenticatedUser.tenantId],
    );
    if (route.rowCount !== 1) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(404).json({ error: "No se encontró la hoja de ruta." });
      return;
    }
    if (!["planificada", "en_curso"].includes(route.rows[0].status)) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({
        error: "Solo se pueden reasignar recursos en rutas pendientes o detenidas por una no conformidad.",
      });
      return;
    }

    const latestReport = await client.query<{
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
       LIMIT 1
       FOR UPDATE`,
      [authenticatedUser.tenantId, routeId],
    );
    if (latestReport.rowCount !== 1) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({ error: "Primero generá el informe de no conformidad." });
      return;
    }
    const deliveredRemitos = await client.query(
      `SELECT 1 FROM remitos
       WHERE tenant_id = $1 AND route_id = $2
         AND status IN ('entregado', 'parcial')
       LIMIT 1`,
      [authenticatedUser.tenantId, routeId],
    );
    if (deliveredRemitos.rowCount) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({
        error: "No se puede reemplazar la asignación después de confirmar entregas de la ruta.",
      });
      return;
    }
    const report = latestReport.rows[0];
    const vehicleMustChange = !report.vtv_valid || !report.insurance_valid;
    const driverMustChange = !report.license_valid;
    if (
      (vehicleMustChange && vehicleId === (report.vehicle_id ?? route.rows[0].vehicle_id)) ||
      (driverMustChange && driverId === (report.driver_user_id ?? route.rows[0].driver_id))
    ) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(422).json({
        error: "Reemplazá la unidad o el chofer que fue rechazado en el informe.",
      });
      return;
    }

    const [vehicleResult, driverResult] = await Promise.all([
      client.query<{
        carrier_id: string | null;
        carrier_name: string | null;
        max_weight_kg: string | null;
        max_volume_m3: string | null;
        max_pallets: number | null;
        vtv_expiration_date: string | null;
        insurance_expiration_date: string | null;
      }>(
        `SELECT v.carrier_id, carrier.name AS carrier_name,
                v.vtv_expiration_date::text, v.insurance_expiration_date::text,
                COALESCE(type_capacity.max_weight_kg, v.max_weight_kg)::text
                  AS max_weight_kg,
                COALESCE(type_capacity.max_volume_m3, v.max_volume_m3)::text
                  AS max_volume_m3,
                COALESCE(type_capacity.max_pallets, 0) AS max_pallets
         FROM vehicles v
         LEFT JOIN carrier_companies carrier
           ON carrier.id = v.carrier_id AND carrier.tenant_id = v.tenant_id
         LEFT JOIN tenant_vehicle_type_capacities type_capacity
           ON type_capacity.tenant_id = v.tenant_id
          AND type_capacity.vehicle_type_key = lower(btrim(v.vehicle_type))
         WHERE v.id = $1 AND v.tenant_id = $2 AND v.is_active = TRUE
           AND (type_capacity.vehicle_type_key IS NULL OR type_capacity.is_active = TRUE)
           AND (v.carrier_id IS NULL OR carrier.is_active = TRUE)
         FOR UPDATE OF v`,
        [vehicleId, authenticatedUser.tenantId],
      ),
      client.query<{
        carrier_id: string | null;
        license_expiration_date: string | null;
      }>(
        `SELECT profile.carrier_id,
                COALESCE(profile.license_expiration, driver.driver_license_expiration_date)::text
                  AS license_expiration_date
         FROM users driver
         LEFT JOIN drivers profile
           ON profile.user_id = driver.id AND profile.tenant_id = driver.tenant_id
         LEFT JOIN carrier_companies carrier
           ON carrier.id = profile.carrier_id AND carrier.tenant_id = profile.tenant_id
         WHERE driver.id = $1 AND driver.tenant_id = $2
           AND driver.is_active = TRUE
           AND (driver.role = 'chofer' OR 'chofer' = ANY(driver.roles))
           AND (profile.id IS NULL OR profile.is_active = TRUE)
           AND (profile.carrier_id IS NULL OR carrier.is_active = TRUE)
         FOR UPDATE OF driver`,
        [driverId, authenticatedUser.tenantId],
      ),
    ]);

    if (vehicleResult.rowCount !== 1 || driverResult.rowCount !== 1) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(400).json({ error: "La unidad o el chofer no existen, están inactivos o no pertenecen a la empresa." });
      return;
    }
    const vehicle = vehicleResult.rows[0];
    const driver = driverResult.rows[0];
    if (vehicle.carrier_id !== driver.carrier_id) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(422).json({
        error: "La unidad y el chofer seleccionados pertenecen a empresas transportistas distintas.",
      });
      return;
    }
    const scheduledDate = route.rows[0].scheduled_date;
    const invalidDocuments = [
      (!vehicle.vtv_expiration_date || vehicle.vtv_expiration_date < scheduledDate) &&
        "La VTV de la unidad elegida no está vigente para la fecha del viaje.",
      (!vehicle.insurance_expiration_date || vehicle.insurance_expiration_date < scheduledDate) &&
        "El seguro de la unidad elegida no está vigente para la fecha del viaje.",
      (!driver.license_expiration_date || driver.license_expiration_date < scheduledDate) &&
        "La licencia del chofer elegido no está vigente para la fecha del viaje.",
    ].filter(Boolean);
    if (invalidDocuments.length > 0) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(422).json({
        error: "No se puede reasignar una ruta con documentación no vigente.",
        errores_bloqueantes: invalidDocuments,
      });
      return;
    }

    const load = await client.query<{
      weight_kg: string;
      volume_m3: string;
      pallets_count: string;
    }>(
      `SELECT COALESCE(SUM(weight_kg), 0)::text AS weight_kg,
              COALESCE(SUM(volume_m3), 0)::text AS volume_m3,
              COALESCE(SUM(pallets_count), 0)::text AS pallets_count
       FROM remitos WHERE route_id = $1 AND tenant_id = $2`,
      [routeId, authenticatedUser.tenantId],
    );
    const totalWeight = Number(load.rows[0].weight_kg);
    const totalVolume = Number(load.rows[0].volume_m3);
    const totalPallets = Number(load.rows[0].pallets_count);
    const maxWeight = Number(vehicle.max_weight_kg);
    const maxVolume = Number(vehicle.max_volume_m3);
    const maxPallets = Number(vehicle.max_pallets);
    const occupancyMode = requestedOccupancyMode ?? route.rows[0].occupancy_mode;
    const occupancyCapacity = occupancyMode === "kg"
      ? maxWeight
      : occupancyMode === "pallets"
        ? maxPallets
        : maxVolume;
    const occupied = occupancyMode === "kg"
      ? totalWeight
      : occupancyMode === "pallets"
        ? totalPallets
        : totalVolume;
    if (
      !Number.isFinite(totalWeight) ||
      !Number.isFinite(totalVolume) ||
      !Number.isFinite(totalPallets) ||
      !Number.isFinite(occupancyCapacity) ||
      occupancyCapacity <= 0 ||
      occupied > occupancyCapacity
    ) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(422).json({
        error: "La unidad seleccionada no tiene capacidad suficiente para la carga de esta hoja de ruta.",
      });
      return;
    }

    const updatedRoute = await client.query(
      `UPDATE routes
       SET vehicle_id = $3, driver_id = $4, carrier_id = $5,
           carrier_company = $6, occupancy_mode = $7, status = 'planificada'
       WHERE id = $1 AND tenant_id = $2
         AND status IN ('planificada', 'en_curso')`,
      [
        routeId,
        authenticatedUser.tenantId,
        vehicleId,
        driverId,
        vehicle.carrier_id,
        vehicle.carrier_name ?? "Flota Propia",
        occupancyMode,
      ],
    );
    if (updatedRoute.rowCount !== 1) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({ error: "La hoja de ruta cambió; volvé a consultar el despacho." });
      return;
    }

    await client.query(
      `UPDATE dispatch_audits
       SET status = 'rechazado',
           observations = CONCAT_WS(' | ', NULLIF(observations, ''),
             'Salida rechazada por no conformidad legal; nueva asignación requerida.')
       WHERE tenant_id = $1 AND route_id = $2 AND status <> 'rechazado'`,
      [authenticatedUser.tenantId, routeId],
    );

    await client.query("COMMIT");
    transactionStarted = false;
    res.status(200).json({ success: true, message: "Unidad y chofer reemplazados para la hoja de ruta." });
  } catch (error) {
    if (transactionStarted && client) await client.query("ROLLBACK");
    next(error);
  } finally {
    client?.release();
  }
};
