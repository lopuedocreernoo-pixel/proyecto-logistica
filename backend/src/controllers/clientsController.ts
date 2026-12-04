import type { RequestHandler } from "express";
import type { PoolClient } from "pg";
import pool from "../config/db";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/;

function getClientProfile(body: Record<string, unknown> | null | undefined) {
  const clientName = typeof body?.client_name === "string"
    ? body.client_name.trim()
    : "";
  const rawTaxId = body?.tax_id;
  const taxId = typeof body?.tax_id === "string" && body.tax_id.trim()
    ? body.tax_id.trim()
    : null;
  const receivingStart = body?.receiving_start ?? null;
  const receivingEnd = body?.receiving_end ?? null;
  const receivingStart2 = body?.receiving_start_2 ?? null;
  const receivingEnd2 = body?.receiving_end_2 ?? null;
  const receivesInTransit = body?.receives_in_transit;
  const dispatchControlMode = body?.dispatch_control_mode;
  const validRange = (start: unknown, end: unknown) =>
    (start === null && end === null) ||
    (typeof start === "string" &&
      typeof end === "string" &&
      timePattern.test(start) &&
      timePattern.test(end) &&
      start < end);
  const validSchedule =
    validRange(receivingStart, receivingEnd) &&
    validRange(receivingStart2, receivingEnd2) &&
    !(receivingStart2 && receivingEnd && receivingStart2 < receivingEnd);
  const validTime = (value: unknown) =>
    value === null || (typeof value === "string" && timePattern.test(value));
  const valid =
    clientName.length > 0 &&
    clientName.length <= 255 &&
    (rawTaxId === null || rawTaxId === undefined || typeof rawTaxId === "string") &&
    (taxId === null || taxId.length <= 50) &&
    validTime(receivingStart) &&
    validTime(receivingEnd) &&
    validTime(receivingStart2) &&
    validTime(receivingEnd2) &&
    validSchedule &&
    typeof receivesInTransit === "boolean" &&
    (dispatchControlMode === "control_unico" ||
      dispatchControlMode === "doble_control");

  return {
    valid,
    clientName,
    taxId,
    receivingStart,
    receivingEnd,
    receivingStart2,
    receivingEnd2,
    receivesInTransit,
    dispatchControlMode,
  };
}

export const getTenantClientDirectory: RequestHandler = async (_req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  if (!authenticatedUser) {
    res.status(401).json({ error: "Se requiere autenticación." });
    return;
  }
  try {
    const result = await pool.query(
      `SELECT c.id AS client_id, c.client_name, c.tax_id,
              c.receiving_start::text AS receiving_start,
              c.receiving_end::text AS receiving_end,
              c.receiving_start_2::text AS receiving_start_2,
              c.receiving_end_2::text AS receiving_end_2,
              c.receives_in_transit, c.dispatch_control_mode,
              c.notification_phone, c.notification_channel,
              c.notification_opt_in, c.notification_consent_at,
              COUNT(DISTINCT rem.id)::int AS remitos_count,
              COUNT(DISTINCT cw.id)::int AS branches_count
       FROM clients c
       LEFT JOIN remitos rem
         ON rem.tenant_id = c.tenant_id
        AND (
          rem.client_id = c.id
          OR rem.client_warehouse_id IN (
            SELECT branch.id FROM client_warehouses branch WHERE branch.client_id = c.id
          )
        )
       LEFT JOIN client_warehouses cw ON cw.client_id = c.id
       WHERE c.tenant_id = $1
       GROUP BY c.id
       ORDER BY c.client_name
       LIMIT 5000`,
      [authenticatedUser.tenantId],
    );
    res.status(200).json({ clients: result.rows });
  } catch (error) {
    next(error);
  }
};

export const createTenantClient: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const profile = getClientProfile(req.body);
  if (!authenticatedUser || !profile.valid) {
    res.status(authenticatedUser ? 400 : 401).json({
      error: authenticatedUser
        ? "El nombre, CUIT, horarios o preferencias del cliente no son válidos."
        : "Se requiere autenticación.",
    });
    return;
  }
  try {
    const duplicate = await pool.query(
      `SELECT 1 FROM clients
       WHERE tenant_id = $1 AND LOWER(BTRIM(client_name)) = LOWER(BTRIM($2))
       LIMIT 1`,
      [authenticatedUser.tenantId, profile.clientName],
    );
    if (duplicate.rowCount) {
      res.status(409).json({ error: "Ya existe un cliente con ese nombre en esta empresa." });
      return;
    }
    const result = await pool.query(
      `INSERT INTO clients
        (tenant_id, client_name, tax_id, receiving_start, receiving_end,
         receiving_start_2, receiving_end_2, receives_in_transit,
         dispatch_control_mode)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id AS client_id, client_name, tax_id`,
      [
        authenticatedUser.tenantId,
        profile.clientName,
        profile.taxId,
        profile.receivingStart,
        profile.receivingEnd,
        profile.receivingStart2,
        profile.receivingEnd2,
        profile.receivesInTransit,
        profile.dispatchControlMode,
      ],
    );
    res.status(201).json({ client: result.rows[0] });
  } catch (error) {
    next(error);
  }
};

export const updateTenantClient: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const clientId = req.params.clientId;
  const profile = getClientProfile(req.body);
  if (
    !authenticatedUser ||
    typeof clientId !== "string" ||
    !uuidPattern.test(clientId) ||
    !profile.valid
  ) {
    res.status(authenticatedUser ? 400 : 401).json({
      error: authenticatedUser
        ? "El cliente, nombre, CUIT, horarios o preferencias no son válidos."
        : "Se requiere autenticación.",
    });
    return;
  }
  try {
    const duplicate = await pool.query(
      `SELECT 1 FROM clients
       WHERE tenant_id = $1 AND id <> $2
         AND LOWER(BTRIM(client_name)) = LOWER(BTRIM($3))
       LIMIT 1`,
      [authenticatedUser.tenantId, clientId, profile.clientName],
    );
    if (duplicate.rowCount) {
      res.status(409).json({ error: "Ya existe otro cliente con ese nombre en esta empresa." });
      return;
    }
    const result = await pool.query(
      `UPDATE clients
       SET client_name = $1, tax_id = $2, receiving_start = $3,
           receiving_end = $4, receiving_start_2 = $5, receiving_end_2 = $6,
           receives_in_transit = $7, dispatch_control_mode = $8
       WHERE id = $9 AND tenant_id = $10
       RETURNING id AS client_id, client_name, tax_id`,
      [
        profile.clientName,
        profile.taxId,
        profile.receivingStart,
        profile.receivingEnd,
        profile.receivingStart2,
        profile.receivingEnd2,
        profile.receivesInTransit,
        profile.dispatchControlMode,
        clientId,
        authenticatedUser.tenantId,
      ],
    );
    if (result.rowCount !== 1) {
      res.status(404).json({ error: "Cliente no encontrado en esta empresa." });
      return;
    }
    res.status(200).json({ client: result.rows[0] });
  } catch (error) {
    next(error);
  }
};

export const deleteTenantClient: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const clientId = req.params.clientId;
  if (
    !authenticatedUser ||
    typeof clientId !== "string" ||
    !uuidPattern.test(clientId)
  ) {
    res.status(authenticatedUser ? 400 : 401).json({
      error: authenticatedUser ? "El cliente no es válido." : "Se requiere autenticación.",
    });
    return;
  }
  try {
    const result = await pool.query(
      `DELETE FROM clients c
       WHERE c.id = $1 AND c.tenant_id = $2
         AND NOT EXISTS (
           SELECT 1 FROM remitos rem
           WHERE rem.client_id = c.id OR rem.client_warehouse_id IN (
               SELECT cw.id FROM client_warehouses cw WHERE cw.client_id = c.id
             )
         )
       RETURNING c.id`,
      [clientId, authenticatedUser.tenantId],
    );
    if (result.rowCount !== 1) {
      const existing = await pool.query(
        `SELECT EXISTS (
           SELECT 1 FROM clients WHERE id = $1 AND tenant_id = $2
         ) AS exists,
         EXISTS (
           SELECT 1 FROM remitos rem
           WHERE rem.client_id = $1 OR rem.client_warehouse_id IN (
               SELECT cw.id FROM client_warehouses cw WHERE cw.client_id = $1
             )
         ) AS has_remitos`,
        [clientId, authenticatedUser.tenantId],
      );
      if (!existing.rows[0]?.exists) {
        res.status(404).json({ error: "Cliente no encontrado en esta empresa." });
        return;
      }
      if (existing.rows[0]?.has_remitos) {
        res.status(409).json({
          error: "No se puede eliminar este cliente porque tiene remitos asociados; conservá su historial y editá sus datos.",
        });
        return;
      }
    }
    res.status(200).json({ message: "Cliente eliminado." });
  } catch (error) {
    next(error);
  }
};

export const getTenantClients: RequestHandler = async (_req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  if (!authenticatedUser) {
    res.status(401).json({ error: "Se requiere autenticación." });
    return;
  }
  try {
    const result = await pool.query(
      `SELECT *
       FROM (
         SELECT c.id AS client_id, c.client_name,
                c.receiving_start::text AS receiving_start,
                c.receiving_end::text AS receiving_end,
                c.receiving_start_2::text AS receiving_start_2,
                c.receiving_end_2::text AS receiving_end_2,
                c.receives_in_transit,
                c.dispatch_control_mode,
                NULL::uuid AS client_warehouse_id,
                NULL::text AS branch_name,
                NULL::text AS address,
                c.receiving_start::text AS effective_receiving_start,
                c.receiving_end::text AS effective_receiving_end,
                c.receiving_start_2::text AS effective_receiving_start_2,
                c.receiving_end_2::text AS effective_receiving_end_2,
                c.receives_in_transit AS effective_receives_in_transit
         FROM clients c
         WHERE c.tenant_id = $1
         UNION ALL
         SELECT c.id AS client_id, c.client_name,
                c.receiving_start::text AS receiving_start,
                c.receiving_end::text AS receiving_end,
                c.receiving_start_2::text AS receiving_start_2,
                c.receiving_end_2::text AS receiving_end_2,
                c.receives_in_transit,
                c.dispatch_control_mode,
                cw.id AS client_warehouse_id,
                cw.branch_name,
                cw.address,
                COALESCE(cw.receiving_start, c.receiving_start)::text AS effective_receiving_start,
                COALESCE(cw.receiving_end, c.receiving_end)::text AS effective_receiving_end,
                COALESCE(cw.receiving_start_2, c.receiving_start_2)::text AS effective_receiving_start_2,
                COALESCE(cw.receiving_end_2, c.receiving_end_2)::text AS effective_receiving_end_2,
                COALESCE(cw.receives_in_transit, c.receives_in_transit) AS effective_receives_in_transit
         FROM clients c
         JOIN client_warehouses cw ON cw.client_id = c.id
         WHERE c.tenant_id = $1
       ) reception_preferences
       ORDER BY client_name, branch_name NULLS FIRST
       LIMIT 5000`,
      [authenticatedUser.tenantId],
    );
    res.status(200).json({ clients: result.rows });
  } catch (error) {
    next(error);
  }
};

export const updateClientReception: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const clientId = req.params.clientId;
  const {
    client_warehouse_id: warehouseId,
    receiving_start: receivingStart,
    receiving_end: receivingEnd,
    receiving_start_2: receivingStart2,
    receiving_end_2: receivingEnd2,
    receives_in_transit: receivesInTransit,
    dispatch_control_mode: dispatchControlMode,
  } = req.body ?? {};
  const isValidRange = (start: unknown, end: unknown) =>
    ((start === null || start === undefined) &&
      (end === null || end === undefined)) ||
    (typeof start === "string" &&
      typeof end === "string" &&
      timePattern.test(start) &&
      timePattern.test(end) &&
      start < end);
  const isReceptionScheduleValid =
    isValidRange(receivingStart, receivingEnd) &&
    isValidRange(receivingStart2, receivingEnd2) &&
    !(receivingStart2 && receivingEnd && receivingStart2 < receivingEnd);
  const validTime = (value: unknown, optional = false) =>
    (optional && value === undefined) ||
    value === null || (typeof value === "string" && timePattern.test(value));
  if (
    !authenticatedUser ||
    typeof clientId !== "string" ||
    !uuidPattern.test(clientId) ||
    (warehouseId !== undefined && !uuidPattern.test(warehouseId)) ||
    !validTime(receivingStart) ||
    !validTime(receivingEnd) ||
    !validTime(receivingStart2, true) ||
    !validTime(receivingEnd2, true) ||
    typeof receivesInTransit !== "boolean" ||
    (!warehouseId &&
      dispatchControlMode !== "control_unico" &&
      dispatchControlMode !== "doble_control") ||
    (warehouseId &&
      dispatchControlMode !== undefined &&
      dispatchControlMode !== "control_unico" &&
      dispatchControlMode !== "doble_control") ||
    !isReceptionScheduleValid
  ) {
    res.status(400).json({ error: "Los horarios y restricciones de recepción no son válidos." });
    return;
  }

  let client: PoolClient | undefined;
  let transactionStarted = false;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    transactionStarted = true;
    const enterpriseClient = await client.query(
      "SELECT 1 FROM clients WHERE id = $1 AND tenant_id = $2 FOR UPDATE",
      [clientId, authenticatedUser.tenantId],
    );
    if (enterpriseClient.rowCount !== 1) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(404).json({ error: "Cliente no encontrado en esta empresa." });
      return;
    }

    if (warehouseId) {
      const updated = await client.query(
        `UPDATE client_warehouses
         SET receiving_start = $1,
             receiving_end = $2,
             receiving_start_2 = $3,
             receiving_end_2 = $4,
             receives_in_transit = $5
         WHERE id = $6 AND client_id = $7
         RETURNING id`,
        [
          receivingStart,
          receivingEnd,
          receivingStart2,
          receivingEnd2,
          receivesInTransit,
          warehouseId,
          clientId,
        ],
      );
      if (updated.rowCount !== 1) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        res.status(404).json({ error: "Sucursal no encontrada para el cliente." });
        return;
      }
    }
    await client.query(
      `UPDATE clients
       SET receiving_start = CASE WHEN $1::boolean THEN $2::time ELSE receiving_start END,
           receiving_end = CASE WHEN $1::boolean THEN $3::time ELSE receiving_end END,
           receiving_start_2 = CASE WHEN $1::boolean THEN $4::time ELSE receiving_start_2 END,
           receiving_end_2 = CASE WHEN $1::boolean THEN $5::time ELSE receiving_end_2 END,
           receives_in_transit = CASE WHEN $1::boolean THEN $6::boolean ELSE receives_in_transit END,
           dispatch_control_mode = CASE WHEN $1::boolean THEN $7 ELSE dispatch_control_mode END
       WHERE id = $8 AND tenant_id = $9`,
      [
        !warehouseId,
        receivingStart,
        receivingEnd,
        receivingStart2,
        receivingEnd2,
        receivesInTransit,
        dispatchControlMode,
        clientId,
        authenticatedUser.tenantId,
      ],
    );
    await client.query("COMMIT");
    transactionStarted = false;
    res.status(200).json({ message: "Preferencias de recepción guardadas." });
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

export const updateClientNotificationPreferences: RequestHandler = async (
  req,
  res,
  next,
) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const clientId = req.params.clientId;
  const { phone, channel, opted_in: optedIn } = req.body ?? {};
  const normalizedPhone = typeof phone === "string" ? phone.trim() : phone;
  if (
    !authenticatedUser ||
    typeof clientId !== "string" ||
    !uuidPattern.test(clientId) ||
    (normalizedPhone !== null &&
      normalizedPhone !== undefined &&
      (typeof normalizedPhone !== "string" ||
        !/^\+[1-9]\d{7,14}$/.test(normalizedPhone))) ||
    (channel !== "whatsapp" && channel !== "sms") ||
    typeof optedIn !== "boolean" ||
    (optedIn && typeof normalizedPhone !== "string")
  ) {
    res.status(authenticatedUser ? 400 : 401).json({
      error: authenticatedUser
        ? "Ingresá un teléfono internacional válido, canal y consentimiento de notificación."
        : "Se requiere autenticación.",
    });
    return;
  }

  try {
    const result = await pool.query(
      `UPDATE clients
       SET notification_phone = $1,
           notification_channel = $2,
           notification_opt_in = $3,
           notification_consent_at = CASE WHEN $3 THEN CURRENT_TIMESTAMP ELSE NULL END
       WHERE id = $4 AND tenant_id = $5
       RETURNING id AS client_id, notification_phone, notification_channel,
                 notification_opt_in, notification_consent_at`,
      [
        normalizedPhone ?? null,
        channel,
        optedIn,
        clientId,
        authenticatedUser.tenantId,
      ],
    );
    if (result.rowCount !== 1) {
      res.status(404).json({ error: "Cliente no encontrado en esta empresa." });
      return;
    }
    res.status(200).json({ notification_preferences: result.rows[0] });
  } catch (error) {
    next(error);
  }
};
