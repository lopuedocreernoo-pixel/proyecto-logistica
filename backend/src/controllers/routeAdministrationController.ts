import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import type { RequestHandler } from "express";
import type { PoolClient } from "pg";
import path from "node:path";
import pool from "../config/db";
import { deliveryStatusToRemitoStatus } from "../services/deliveryStatuses";
import {
  parseAdministrativeDeliveryResults,
  type AdministrativeDeliveryResult,
} from "../services/administrativeDeliveryResults";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const routeClosureDirectory = path.resolve(
  process.env.ROUTE_CLOSURE_DIR ??
    path.resolve(__dirname, "../../storage/route-closures"),
);
const maximumClosureReasonLength = 2000;
const maximumClosureFiles = 5;
const maximumClosureBytes = 25 * 1024 * 1024;
const allowedContentTypes: Record<string, string> = {
  ".pdf": "application/pdf",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
};

interface ClosureFile {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

function getUploadedFiles(req: Parameters<RequestHandler>[0]): ClosureFile[] {
  return Array.isArray(req.files) ? req.files : [];
}

function isValidRouteId(value: unknown): value is string {
  return typeof value === "string" && uuidPattern.test(value);
}

function normalizeOriginalFilename(value: string): string {
  const filename = value
    .split(/[\\/]/)
    .pop()
    ?.replace(/[\u0000-\u001f\u007f]/g, "")
    .trim() ?? "";
  return filename.slice(0, 255) || "archivo";
}

function uploadedFileExtension(filename: string): string {
  return path.extname(filename).toLowerCase();
}

function isSupportedClosureFile(file: ClosureFile): boolean {
  const extension = uploadedFileExtension(file.originalname);
  if (allowedContentTypes[extension] !== file.mimetype) return false;

  if (extension === ".pdf") {
    return file.buffer.subarray(0, 5).toString("ascii") === "%PDF-";
  }
  if (extension === ".jpg" || extension === ".jpeg") {
    return (
      file.buffer.length >= 3 &&
      file.buffer[0] === 0xff &&
      file.buffer[1] === 0xd8 &&
      file.buffer[2] === 0xff
    );
  }
  return (
    extension === ".png" &&
    file.buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  );
}

export const closeRouteAdministratively: RequestHandler = async (
  req,
  res,
  next,
) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const tenantId = authenticatedUser?.tenantId;
  const userId = authenticatedUser?.userId;
  const routeId = req.params.routeId;
  const reason =
    typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
  const files = getUploadedFiles(req);
  const deliveryResults = parseAdministrativeDeliveryResults(req.body?.results);

  if (!tenantId || !userId || !isValidRouteId(routeId)) {
    res.status(400).json({
      error: "No se pudo identificar la empresa, el usuario o la hoja de ruta.",
    });
    return;
  }
  if (reason.length === 0 || reason.length > maximumClosureReasonLength) {
    res.status(400).json({
      error: "Escribí el motivo del cierre (máximo 2000 caracteres).",
    });
    return;
  }
  if (files.length === 0 || files.length > maximumClosureFiles) {
    res.status(400).json({
      error: "Adjuntá entre 1 y 5 archivos PDF, JPG o PNG.",
    });
    return;
  }
  if (files.some((file) => !isSupportedClosureFile(file))) {
    res.status(400).json({
      error: "Uno de los adjuntos no es un PDF, JPG o PNG válido.",
    });
    return;
  }
  if (files.reduce((total, file) => total + file.size, 0) > maximumClosureBytes) {
    res.status(400).json({
      error: "Los adjuntos no pueden superar 25 MiB en total.",
    });
    return;
  }
  if (deliveryResults === null) {
    res.status(400).json({
      error: "Revisá el resultado seleccionado para cada remito pendiente.",
    });
    return;
  }

  const client = await pool.connect();
  const savedPaths: string[] = [];
  let transactionStarted = false;
  try {
    await client.query("BEGIN");
    transactionStarted = true;

    const route = await client.query<{ status: string; driver_id: string | null }>(
      `SELECT status, driver_id
       FROM routes
       WHERE id = $1 AND tenant_id = $2
       FOR UPDATE`,
      [routeId, tenantId],
    );
    if (route.rowCount !== 1) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(404).json({ error: "Hoja de ruta no encontrada." });
      return;
    }
    if (!["planificada", "en_curso"].includes(route.rows[0].status)) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({
        error: "Solo se pueden cerrar administrativamente rutas planificadas o en curso.",
      });
      return;
    }

    const existingClosure = await client.query(
      `SELECT 1
       FROM route_administrative_closures
       WHERE tenant_id = $1 AND route_id = $2`,
      [tenantId, routeId],
    );
    if (existingClosure.rowCount !== 0) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({ error: "La hoja ya tiene un cierre administrativo." });
      return;
    }

    const remitos = await client.query<{ id: string; status: string }>(
      `SELECT id, status
       FROM remitos
       WHERE tenant_id = $1 AND route_id = $2
       ORDER BY stop_order NULLS LAST, created_at, remito_number
       FOR UPDATE`,
      [tenantId, routeId],
    );
    const unresolvedRemitos = remitos.rows.filter(
      (remito) => !["entregado", "parcial", "rechazado"].includes(remito.status),
    );
    const submittedIds = new Set(deliveryResults.map((result) => result.remito_id));
    if (
      submittedIds.size !== deliveryResults.length ||
      submittedIds.size !== unresolvedRemitos.length ||
      unresolvedRemitos.some((remito) => !submittedIds.has(remito.id))
    ) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(400).json({
        error: "Seleccioná un resultado para cada remito pendiente de esta ruta.",
      });
      return;
    }

    const directory = path.join(
      routeClosureDirectory,
      tenantId,
      routeId,
    );
    await mkdir(directory, { recursive: true });

    const attachments = files.map((file) => {
      const originalFilename = normalizeOriginalFilename(file.originalname);
      const extension = uploadedFileExtension(originalFilename);
      const storedFilename = `${randomUUID()}${extension}`;
      return {
        id: randomUUID(),
        originalFilename,
        storedFilename,
        contentType: file.mimetype,
        size: file.size,
        buffer: file.buffer,
        fullPath: path.join(directory, storedFilename),
      };
    });

    for (const attachment of attachments) {
      await writeFile(attachment.fullPath, attachment.buffer, { flag: "wx" });
      savedPaths.push(attachment.fullPath);
    }

    const closure = await client.query<{ id: string }>(
      `INSERT INTO route_administrative_closures
        (tenant_id, route_id, closed_by, reason)
       VALUES ($1, $2, $3, $4)
       RETURNING id`,
      [
        tenantId,
        routeId,
        userId,
        reason,
      ],
    );

    for (const attachment of attachments) {
      await client.query(
        `INSERT INTO route_closure_attachments
          (id, closure_id, original_filename, stored_filename, content_type, file_size)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          attachment.id,
          closure.rows[0].id,
          attachment.originalFilename,
          attachment.storedFilename,
          attachment.contentType,
          attachment.size,
        ],
      );
    }

    const eventTimestamp = new Date().toISOString();
    for (const result of deliveryResults) {
      await client.query(
        `INSERT INTO delivery_events
          (tenant_id, route_id, remito_id, driver_user_id, recorded_by_user_id,
           administrative_closure_id, status, reason_code, custom_reason,
           event_timestamp_utc)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          tenantId,
          routeId,
          result.remito_id,
          route.rows[0].driver_id,
          userId,
          closure.rows[0].id,
          result.status,
          result.reason_code ?? null,
          result.custom_reason?.trim() || null,
          eventTimestamp,
        ],
      );
      await client.query(
        `UPDATE remitos
         SET status = $1,
             route_id = CASE WHEN $2 THEN NULL ELSE route_id END,
             stop_order = CASE WHEN $2 THEN NULL ELSE stop_order END
         WHERE id = $3 AND tenant_id = $4 AND route_id = $5`,
        [
          deliveryStatusToRemitoStatus[result.status],
          result.status === "rechazado_total",
          result.remito_id,
          tenantId,
          routeId,
        ],
      );
    }

    await client.query(
      `UPDATE routes
       SET status = 'completada'
       WHERE id = $1 AND tenant_id = $2`,
      [routeId, tenantId],
    );
    await client.query(
      `INSERT INTO route_status_events
        (tenant_id, route_id, from_status, to_status, changed_by, reason)
       VALUES ($1, $2, $3, 'completada', $4, $5)`,
      [tenantId, routeId, route.rows[0].status, userId, `Cierre por operador de tráfico: ${reason}`],
    );
    await client.query("COMMIT");
    transactionStarted = false;

    res.status(200).json({
      message: "Viaje cerrado administrativamente y resultados de entrega registrados.",
      closure_id: closure.rows[0].id,
      resultados_procesados: deliveryResults.length,
    });
  } catch (error) {
    let failure = error;
    if (transactionStarted) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        failure = rollbackError;
      }
    }
    for (const savedPath of savedPaths) {
      try {
        await rm(savedPath, { force: true });
      } catch (cleanupError) {
        next(cleanupError);
        return;
      }
    }
    next(failure);
  } finally {
    client.release();
  }
};

export const removeRemitoFromPlannedRoute: RequestHandler = async (
  req,
  res,
  next,
) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const tenantId = authenticatedUser?.tenantId;
  const { routeId, remitoId } = req.params;
  if (!tenantId || !isValidRouteId(routeId) || !isValidRouteId(remitoId)) {
    res.status(400).json({ error: "La hoja de ruta o el remito no son válidos." });
    return;
  }

  let client: PoolClient | undefined;
  let transactionStarted = false;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    transactionStarted = true;

    const route = await client.query<{ status: string }>(
      `SELECT status
       FROM routes
       WHERE id = $1 AND tenant_id = $2
       FOR UPDATE`,
      [routeId, tenantId],
    );
    if (route.rowCount !== 1) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(404).json({ error: "Hoja de ruta no encontrada." });
      return;
    }
    if (route.rows[0].status !== "planificada") {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({
        error: "Solo se pueden quitar remitos de hojas de ruta planificadas.",
      });
      return;
    }

    const remito = await client.query<{ status: string }>(
      `SELECT status
       FROM remitos
       WHERE id = $1 AND tenant_id = $2 AND route_id = $3
       FOR UPDATE`,
      [remitoId, tenantId, routeId],
    );
    if (remito.rowCount !== 1) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(404).json({ error: "El remito no pertenece a esta hoja de ruta." });
      return;
    }
    if (!["asignado", "pendiente"].includes(remito.rows[0].status)) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({
        error: "No se puede quitar un remito que ya tiene una rendición registrada.",
      });
      return;
    }

    const updated = await client.query(
      `UPDATE remitos
       SET route_id = NULL, status = 'pendiente', stop_order = NULL,
           route_urgent = FALSE
       WHERE id = $1 AND tenant_id = $2 AND route_id = $3
       RETURNING id`,
      [remitoId, tenantId, routeId],
    );
    if (updated.rowCount !== 1) {
      throw new Error("No se pudo devolver el remito a pendientes.");
    }

    await client.query("COMMIT");
    transactionStarted = false;
    res.status(200).json({
      message: "Remito quitado de la hoja de ruta y devuelto a pendientes.",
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

export const cancelPlannedRoute: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const tenantId = authenticatedUser?.tenantId;
  const routeId = req.params.routeId;
  if (!tenantId || !isValidRouteId(routeId)) {
    res.status(400).json({ error: "La hoja de ruta no es válida." });
    return;
  }

  let client: PoolClient | undefined;
  let transactionStarted = false;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    transactionStarted = true;

    const route = await client.query<{ status: string }>(
      `SELECT status
       FROM routes
       WHERE id = $1 AND tenant_id = $2
       FOR UPDATE`,
      [routeId, tenantId],
    );
    if (route.rowCount !== 1) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(404).json({ error: "Hoja de ruta no encontrada." });
      return;
    }
    if (route.rows[0].status !== "planificada") {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({
        error: "Solo se pueden eliminar hojas de ruta planificadas.",
      });
      return;
    }

    const routeDeliveries = await client.query<{ has_delivery: boolean }>(
      `SELECT EXISTS (
         SELECT 1
         FROM remitos rem
         WHERE rem.route_id = $1
           AND rem.tenant_id = $2
           AND rem.status NOT IN ('asignado', 'pendiente')
       ) OR EXISTS (
         SELECT 1
         FROM delivery_events event
         WHERE event.route_id = $1 AND event.tenant_id = $2
       ) AS has_delivery`,
      [routeId, tenantId],
    );
    if (routeDeliveries.rows[0].has_delivery) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({
        error:
          "La hoja tiene remitos rendidos; no se puede eliminar ni devolver su carga a pendientes.",
      });
      return;
    }

    await client.query(
      `UPDATE remitos
       SET route_id = NULL, status = 'pendiente', stop_order = NULL,
           route_urgent = FALSE
       WHERE route_id = $1 AND tenant_id = $2`,
      [routeId, tenantId],
    );
    await client.query(
      `UPDATE routes
       SET status = 'cancelada'
       WHERE id = $1 AND tenant_id = $2`,
      [routeId, tenantId],
    );
    await client.query(
      `INSERT INTO route_status_events
        (tenant_id, route_id, from_status, to_status, changed_by, reason)
       VALUES ($1, $2, 'planificada', 'cancelada', $3, 'Hoja de ruta cancelada por administración.')`,
      [tenantId, routeId, authenticatedUser?.userId ?? null],
    );

    await client.query("COMMIT");
    transactionStarted = false;
    res.status(200).json({
      message: "Hoja de ruta eliminada de la operación; sus remitos volvieron a pendientes.",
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

export const downloadRouteClosureAttachment: RequestHandler = async (
  req,
  res,
  next,
) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const tenantId = authenticatedUser?.tenantId;
  const { routeId, attachmentId } = req.params;
  if (!tenantId || !isValidRouteId(routeId) || !isValidRouteId(attachmentId)) {
    res.status(404).json({ error: "Adjunto de cierre no encontrado." });
    return;
  }

  try {
    const attachment = await pool.query<{
      original_filename: string;
      stored_filename: string;
      content_type: string;
    }>(
      `SELECT file.original_filename, file.stored_filename, file.content_type
       FROM route_closure_attachments file
       JOIN route_administrative_closures closure
         ON closure.id = file.closure_id
       WHERE closure.tenant_id = $1
         AND closure.route_id = $2
         AND file.id = $3`,
      [tenantId, routeId, attachmentId],
    );
    if (attachment.rowCount !== 1) {
      res.status(404).json({ error: "Adjunto de cierre no encontrado." });
      return;
    }

    const file = attachment.rows[0];
    const filePath = path.join(
      routeClosureDirectory,
      tenantId,
      routeId,
      file.stored_filename,
    );
    res.type(file.content_type).download(
      filePath,
      file.original_filename,
      (error) => {
        if (error && !res.headersSent) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            res.status(404).json({ error: "El archivo no está disponible." });
            return;
          }
          next(error);
        }
      },
    );
  } catch (error) {
    next(error);
  }
};
