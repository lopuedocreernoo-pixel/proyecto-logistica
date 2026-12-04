import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import PDFDocument from "pdfkit";
import type { RequestHandler } from "express";
import type { PoolClient } from "pg";
import Tesseract from "tesseract.js";
import pool from "../config/db";
import { OcrCapacityError, OcrJobLimiter } from "../services/ocrJobLimiter";
import { deliveryStatusToRemitoStatus } from "../services/deliveryStatuses";
import { deliveryReasons } from "../services/deliveryReasons";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const evidenceFilenamePattern = /^REM-[\p{L}\p{N}._-]+_\d{8}T\d{9}Z\.pdf$/u;
const wrongRemitoMessage = "Remito Equivocado favor de cargar el correcto";
const evidenceDirectory =
  path.resolve(
    process.env.DELIVERY_EVIDENCE_DIR ??
      path.resolve(__dirname, "../../storage/delivery-evidence"),
  );
const ocrLanguageDirectory = path.resolve(
  process.env.TESSERACT_LANG_PATH ?? path.resolve(__dirname, "../.."),
);
const ocrCacheDirectory = path.resolve(
  process.env.TESSERACT_CACHE_PATH ??
    path.resolve(__dirname, "../../storage/tesseract-cache"),
);

let workerPromise: Promise<Tesseract.Worker> | undefined;

function readOcrLimit(
  name: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  const rawValue = process.env[name];
  if (rawValue === undefined) return fallback;
  const value = Number(rawValue);
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be an integer between ${minimum} and ${maximum}`);
  }
  return value;
}

const maxConcurrentOcrJobs = readOcrLimit(
  "OCR_MAX_CONCURRENT_JOBS",
  1,
  1,
  4,
);
const maxQueuedOcrJobs = readOcrLimit("OCR_MAX_QUEUED_JOBS", 4, 0, 32);
const ocrJobLimiter = new OcrJobLimiter(
  maxConcurrentOcrJobs,
  maxQueuedOcrJobs,
);

interface RemitoForDelivery {
  id: string;
  remito_number: string;
  status: string;
}

const validDeliveryStatuses = new Set(Object.keys(deliveryStatusToRemitoStatus));

function getOcrWorker(): Promise<Tesseract.Worker> {
  if (!workerPromise) {
    workerPromise = Tesseract.createWorker("eng+spa", undefined, {
      cachePath: ocrCacheDirectory,
      langPath: ocrLanguageDirectory,
      gzip: false,
    }).then(async (worker) => {
      await worker.setParameters({
        tessedit_char_whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-./",
      });
      return worker;
    }).catch((error: unknown) => {
      workerPromise = undefined;
      throw error;
    });
  }
  return workerPromise;
}

function isSupportedImage(buffer: Buffer): boolean {
  const isJpeg =
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff;
  const isPng =
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
  return isJpeg || isPng;
}

function normalizeNumber(value: string): string {
  return value.normalize("NFKC").toLocaleUpperCase("es").replace(/[^A-Z0-9]/g, "");
}

function containsExactRemitoNumber(ocrText: string, remitoNumber: string): boolean {
  const normalizedNumber = normalizeNumber(remitoNumber);
  if (!normalizedNumber) return false;

  const separatedNumber = [...normalizedNumber]
    .map((character) => character.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("[^A-Z0-9]*");
  const expression = new RegExp(
    `(?:^|[^A-Z0-9])${separatedNumber}(?:$|[^A-Z0-9])`,
    "iu",
  );
  return expression.test(ocrText.normalize("NFKC").toLocaleUpperCase("es"));
}

function createPdf(image: Buffer, remitoNumber: string, createdAt: Date): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const document = new PDFDocument({ size: "A4", margin: 40 });
    const chunks: Buffer[] = [];
    document.on("data", (chunk: Buffer) => chunks.push(chunk));
    document.once("error", reject);
    document.once("end", () => resolve(Buffer.concat(chunks)));

    document
      .fontSize(18)
      .text("Comprobante de entrega", { align: "center" })
      .moveDown(0.5)
      .fontSize(12)
      .text(`Número de remito: ${remitoNumber}`)
      .text(`Fecha de rendición: ${createdAt.toISOString()}`)
      .moveDown();

    document.image(image, {
      fit: [document.page.width - 80, document.page.height - 180],
      align: "center",
      valign: "center",
    });
    document.end();
  });
}

function safeFilenameNumber(remitoNumber: string): string {
  return remitoNumber
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}._-]/gu, "_")
    .replace(/^\.+/, "")
    .slice(0, 100) || "sin-numero";
}

export const submitDeliveryWithValidation: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const requestedStatus = req.body?.status;
  const requestedReason = req.body?.reason_code;
  const requestedCustomReason = req.body?.custom_reason;
  if (!authenticatedUser?.userId) {
    res.status(401).json({ error: "El token de autenticación no identifica al chofer." });
    return;
  }

  if (
    !req.file ||
    !isSupportedImage(req.file.buffer) ||
    typeof req.body?.route_id !== "string" ||
    !uuidPattern.test(req.body.route_id) ||
    typeof req.body?.remito_id !== "string" ||
    !uuidPattern.test(req.body.remito_id) ||
    typeof req.body?.status !== "string" ||
    !validDeliveryStatuses.has(req.body.status) ||
    (req.body.reason_code !== undefined &&
      (typeof req.body.reason_code !== "string" ||
        req.body.reason_code.length > 150)) ||
    (req.body.custom_reason !== undefined &&
      (typeof req.body.custom_reason !== "string" ||
        req.body.custom_reason.length > 2000))
  ) {
    res.status(400).json({
      error: "Se requiere una foto JPG/PNG válida, route_id y remito_id.",
    });
    return;
  }
  if (
    requestedStatus !== "entregado_conforme" &&
    (typeof requestedReason !== "string" ||
      !deliveryReasons[requestedStatus as string]?.includes(requestedReason))
  ) {
    res.status(400).json({ error: "Seleccioná un motivo válido para el resultado." });
    return;
  }
  if (
    requestedReason === "Otro motivo" &&
    (typeof requestedCustomReason !== "string" ||
      requestedCustomReason.trim().length === 0)
  ) {
    res.status(400).json({ error: "Describí brevemente el otro motivo." });
    return;
  }

  const { route_id: routeId, remito_id: remitoId } = req.body as {
    route_id: string;
    remito_id: string;
    status: string;
    reason_code?: string;
    custom_reason?: string;
  };
  const eventStatus = req.body.status as string;
  const reasonCode =
    typeof req.body.reason_code === "string" ? req.body.reason_code.trim() : null;
  const customReason =
    typeof req.body.custom_reason === "string" ? req.body.custom_reason.trim() : null;
  let client: PoolClient | undefined;
  let transactionStarted = false;
  let savedFilePath: string | undefined;
  let releaseOcrSlot: (() => void) | undefined;

  try {
    releaseOcrSlot = await ocrJobLimiter.acquire();
    client = await pool.connect();
    await client.query("BEGIN");
    transactionStarted = true;

    const route = await client.query(
      `SELECT 1
       FROM routes
       WHERE id = $1 AND tenant_id = $2 AND driver_id = $3
       FOR UPDATE`,
      [routeId, authenticatedUser.tenantId, authenticatedUser.userId],
    );
    if (route.rowCount !== 1) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(404).json({ error: "Hoja de ruta no encontrada o no asignada a este chofer." });
      return;
    }

    const remito = await client.query<RemitoForDelivery>(
      `SELECT id, remito_number, status
       FROM remitos
       WHERE id = $1 AND tenant_id = $2 AND route_id = $3
       FOR UPDATE`,
      [remitoId, authenticatedUser.tenantId, routeId],
    );
    if (remito.rowCount !== 1) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(404).json({ error: "Remito no encontrado en esta hoja de ruta." });
      return;
    }
    const previousEvent = await client.query<{
      status: string;
      pdf_report_url: string | null;
    }>(
        `SELECT status, pdf_report_url
         FROM delivery_events
         WHERE tenant_id = $1 AND route_id = $2 AND remito_id = $3
         ORDER BY event_timestamp_utc DESC, id DESC
         LIMIT 1`,
        [authenticatedUser.tenantId, routeId, remitoId],
      );
    if (previousEvent.rows.length > 0) {
      const previous = previousEvent.rows[0];
      await client.query("ROLLBACK");
      transactionStarted = false;
      if (previous.status === eventStatus && previous.pdf_report_url) {
        res.status(200).json({
          success: true,
          message: "La entrega ya estaba sincronizada.",
          remito_id: remitoId,
          status: deliveryStatusToRemitoStatus[eventStatus],
          file_saved: path.basename(previous.pdf_report_url),
          pdf_url: previous.pdf_report_url,
        });
      } else {
        res.status(409).json({ error: "Este remito ya tiene una rendición registrada." });
      }
      return;
    }
    if (["entregado", "parcial", "rechazado"].includes(remito.rows[0].status)) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({ error: "Este remito ya fue rendido." });
      return;
    }

    const worker = await getOcrWorker();
    const ocrResult = await worker.recognize(req.file.buffer);
    if (!containsExactRemitoNumber(ocrResult.data.text, remito.rows[0].remito_number)) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(400).json({
        success: false,
        message: wrongRemitoMessage,
      });
      return;
    }

    const createdAt = new Date();
    const timestamp = createdAt.toISOString().replace(/[-:.]/g, "");
    const filename = `REM-${safeFilenameNumber(remito.rows[0].remito_number)}_${timestamp}.pdf`;
    const pdf = await createPdf(req.file.buffer, remito.rows[0].remito_number, createdAt);
    await mkdir(evidenceDirectory, { recursive: true });
    savedFilePath = path.join(evidenceDirectory, filename);
    await writeFile(savedFilePath, pdf, { flag: "wx" });

    const pdfUrl = `/api/deliveries/evidence/${encodeURIComponent(filename)}`;
    const eventTimestamp = createdAt.toISOString();
    const insertedEvent = await client.query<{ id: string }>(
      `INSERT INTO delivery_events
        (tenant_id, route_id, remito_id, driver_user_id, status,
         reason_code, custom_reason, pdf_report_url, event_timestamp_utc)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id`,
      [
        authenticatedUser.tenantId,
        routeId,
        remitoId,
        authenticatedUser.userId,
        eventStatus,
        reasonCode,
        customReason,
        pdfUrl,
        eventTimestamp,
      ],
    );

    await client.query(
      `UPDATE remitos
       SET status = $1,
           route_id = CASE WHEN $4 THEN NULL ELSE route_id END,
           stop_order = CASE WHEN $4 THEN NULL ELSE stop_order END
       WHERE id = $2 AND tenant_id = $3 AND route_id = $5`,
      [
        deliveryStatusToRemitoStatus[eventStatus],
        remitoId,
        authenticatedUser.tenantId,
        eventStatus === "rechazado_total",
        routeId,
      ],
    );
    await client.query("COMMIT");
    transactionStarted = false;

    res.status(200).json({
      success: true,
      message: "Entrega rendida y validada correctamente.",
      event_id: insertedEvent.rows[0].id,
      remito_id: remitoId,
      remito_number: remito.rows[0].remito_number,
      status: deliveryStatusToRemitoStatus[eventStatus],
      file_saved: filename,
      pdf_url: pdfUrl,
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
    if (savedFilePath) {
      try {
        await rm(savedFilePath, { force: true });
      } catch (cleanupError) {
        next(cleanupError);
        return;
      }
    }
    if (error instanceof OcrCapacityError) {
      res.status(503).json({ error: error.message });
      return;
    }
    next(error);
  } finally {
    releaseOcrSlot?.();
    client?.release();
  }
};

export const downloadDeliveryEvidence: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const filename = req.params.filename;
  if (
    !authenticatedUser ||
    typeof filename !== "string" ||
    !evidenceFilenamePattern.test(filename)
  ) {
    res.status(404).json({ error: "Comprobante no encontrado." });
    return;
  }

  try {
    const result = await pool.query(
      `SELECT 1
       FROM delivery_events
       WHERE tenant_id = $1 AND pdf_report_url = $2`,
      [
        authenticatedUser.tenantId,
        `/api/deliveries/evidence/${encodeURIComponent(filename)}`,
      ],
    );
    if (result.rowCount !== 1) {
      res.status(404).json({ error: "Comprobante no encontrado." });
      return;
    }

    res.type("application/pdf").download(
      path.join(evidenceDirectory, filename),
      filename,
      (error) => {
        if (error && !res.headersSent) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            res.status(404).json({ error: "Comprobante no encontrado." });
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
