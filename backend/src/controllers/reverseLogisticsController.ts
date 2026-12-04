import type { RequestHandler } from "express";
import type { PoolClient } from "pg";
import pool from "../config/db";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const maximumDescriptionLength = 10_000;
const maximumPhotoEvidenceLength = 100_000;
const maximumInteger = 2_147_483_647;

function isOptionalUuid(value: unknown): value is string | null | undefined {
  return value === undefined || value === null ||
    (typeof value === "string" && uuidPattern.test(value));
}

interface PickupRequestRecord {
  id: string;
  approval_status: string;
  driver_user_id: string;
  was_collected: boolean | null;
  actual_quantity: number | null;
}

export const requestAdHocPickup: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const {
    route_id: routeId,
    remito_id: remitoId,
    client_name: clientName,
    item_description: itemDescription,
    requested_quantity: requestedQuantity,
  } = req.body ?? {};

  if (
    !authenticatedUser?.userId ||
    typeof routeId !== "string" ||
    !uuidPattern.test(routeId) ||
    !isOptionalUuid(remitoId) ||
    typeof clientName !== "string" ||
    clientName.trim().length === 0 ||
    clientName.trim().length > 255 ||
    typeof itemDescription !== "string" ||
    itemDescription.trim().length === 0 ||
    itemDescription.trim().length > maximumDescriptionLength ||
    !Number.isSafeInteger(requestedQuantity) ||
    requestedQuantity < 1 ||
    requestedQuantity > maximumInteger
  ) {
    res.status(400).json({
      error: "Se requieren route_id, client_name, item_description y requested_quantity válidos.",
    });
    return;
  }

  let client: PoolClient | undefined;
  let transactionStarted = false;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    transactionStarted = true;

    const route = await client.query<{ driver_id: string | null }>(
      "SELECT driver_id FROM routes WHERE id = $1 AND tenant_id = $2 FOR UPDATE",
      [routeId, authenticatedUser.tenantId],
    );
    if (route.rowCount !== 1) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(404).json({ error: "Hoja de ruta no encontrada en esta empresa." });
      return;
    }

    if (route.rows[0].driver_id !== authenticatedUser.userId) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(403).json({ error: "No estás asignado como chofer a esta hoja de ruta." });
      return;
    }

    if (remitoId) {
      const remito = await client.query(
        `SELECT 1
         FROM remitos
         WHERE id = $1 AND tenant_id = $2 AND route_id = $3
         FOR UPDATE`,
        [remitoId, authenticatedUser.tenantId, routeId],
      );
      if (remito.rowCount !== 1) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        res.status(404).json({ error: "El remito no pertenece a la ruta indicada." });
        return;
      }
    }

    const result = await client.query<{ id: string; approval_status: string }>(
      `INSERT INTO reverse_logistics_requests
        (tenant_id, route_id, driver_user_id, client_name, item_description,
         requested_quantity, approval_status, remito_id)
       VALUES ($1, $2, $3, $4, $5, $6, 'pendiente_aprobacion', $7)
       RETURNING id, approval_status`,
      [
        authenticatedUser.tenantId,
        routeId,
        authenticatedUser.userId,
        clientName.trim(),
        itemDescription.trim(),
        requestedQuantity,
        remitoId ?? null,
      ],
    );

    await client.query("COMMIT");
    transactionStarted = false;
    res.status(201).json({
      success: true,
      message: "Solicitud de retiro enviada a la central para aprobación.",
      request_id: result.rows[0].id,
      status: result.rows[0].approval_status,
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

export const approveOrRejectPickup: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const requestId =
    typeof req.params.requestId === "string" ? req.params.requestId : "";
  const { approval_status: approvalStatus } = req.body ?? {};

  if (
    !authenticatedUser ||
    !requestId ||
    !uuidPattern.test(requestId) ||
    !["aprobado", "rechazado"].includes(approvalStatus)
  ) {
    res.status(400).json({
      error: 'Se requiere un request_id válido y approval_status "aprobado" o "rechazado".',
    });
    return;
  }

  try {
    const result = await pool.query<{ id: string; approval_status: string }>(
      `UPDATE reverse_logistics_requests
       SET approval_status = $1
       WHERE id = $2
         AND tenant_id = $3
         AND approval_status = 'pendiente_aprobacion'
       RETURNING id, approval_status`,
      [approvalStatus, requestId, authenticatedUser.tenantId],
    );

    if (result.rowCount !== 1) {
      const existing = await pool.query(
        "SELECT 1 FROM reverse_logistics_requests WHERE id = $1 AND tenant_id = $2",
        [requestId, authenticatedUser.tenantId],
      );
      if (existing.rowCount !== 1) {
        res.status(404).json({ error: "Solicitud de retiro no encontrada." });
        return;
      }
      res.status(409).json({
        error: "La solicitud ya fue aprobada, rechazada o confirmada; no admite otra decisión.",
      });
      return;
    }

    res.status(200).json({
      success: true,
      message: `Solicitud de retiro ${result.rows[0].approval_status} con éxito.`,
      request_id: result.rows[0].id,
      status: result.rows[0].approval_status,
    });
  } catch (error) {
    next(error);
  }
};

export const confirmPickupExecution: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const requestId =
    typeof req.params.requestId === "string" ? req.params.requestId : "";
  const { was_collected: wasCollected, actual_quantity: actualQuantity, photo_evidence_url: photoEvidenceUrl } = req.body ?? {};

  if (
    !authenticatedUser?.userId ||
    !requestId ||
    !uuidPattern.test(requestId) ||
    typeof wasCollected !== "boolean" ||
    (actualQuantity !== undefined &&
      (!Number.isSafeInteger(actualQuantity) ||
        actualQuantity < 0 ||
        actualQuantity > maximumInteger)) ||
    (photoEvidenceUrl !== undefined &&
      photoEvidenceUrl !== null &&
      (typeof photoEvidenceUrl !== "string" ||
        photoEvidenceUrl.length > maximumPhotoEvidenceLength))
  ) {
    res.status(400).json({
      error: "Se requiere request_id válido y was_collected true/false; la cantidad y foto deben ser válidas.",
    });
    return;
  }

  const actualQuantityToSave = wasCollected ? (actualQuantity ?? 0) : 0;
  try {
    const result = await pool.query<PickupRequestRecord>(
      `UPDATE reverse_logistics_requests
       SET was_collected = $1,
           actual_quantity = $2,
           photo_evidence_url = $3
       WHERE id = $4
         AND tenant_id = $5
         AND driver_user_id = $6
         AND approval_status = 'aprobado'
         AND was_collected IS NULL
       RETURNING id, approval_status, driver_user_id, was_collected, actual_quantity`,
      [
        wasCollected,
        actualQuantityToSave,
        photoEvidenceUrl || null,
        requestId,
        authenticatedUser.tenantId,
        authenticatedUser.userId,
      ],
    );

    if (result.rowCount !== 1) {
      const existing = await pool.query<{ driver_user_id: string | null; approval_status: string; was_collected: boolean | null }>(
        `SELECT driver_user_id, approval_status, was_collected
         FROM reverse_logistics_requests
         WHERE id = $1 AND tenant_id = $2`,
        [requestId, authenticatedUser.tenantId],
      );
      if (existing.rowCount !== 1) {
        res.status(404).json({ error: "Solicitud de retiro no encontrada." });
        return;
      }
      if (existing.rows[0].driver_user_id !== authenticatedUser.userId) {
        res.status(403).json({ error: "Esta solicitud no pertenece al chofer autenticado." });
        return;
      }
      if (existing.rows[0].approval_status !== "aprobado") {
        res.status(409).json({ error: "Solo se pueden confirmar solicitudes aprobadas." });
        return;
      }
      res.status(409).json({ error: "La ejecución de este retiro ya fue confirmada." });
      return;
    }

    res.status(200).json({
      success: true,
      message: "Confirmación de retiro registrada en el sistema.",
      data: {
        id: result.rows[0].id,
        was_collected: result.rows[0].was_collected,
        actual_quantity: result.rows[0].actual_quantity,
      },
    });
  } catch (error) {
    next(error);
  }
};
