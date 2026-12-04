import bcrypt from "bcrypt";
import { access } from "node:fs/promises";
import path from "node:path";
import type { RequestHandler } from "express";
import jwt from "jsonwebtoken";
import pool from "../config/db";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const evidenceFilenamePattern = /^REM-[\p{L}\p{N}._-]+_\d{8}T\d{9}Z\.pdf$/u;
const evidenceDirectory = path.resolve(
  process.env.DELIVERY_EVIDENCE_DIR ??
    path.resolve(__dirname, "../../storage/delivery-evidence"),
);

interface ClientPortalIdentity {
  tenantId: string;
  clientId: string;
  accountId: string;
}

function isValidPassword(password: unknown): password is string {
  return typeof password === "string" &&
    Buffer.byteLength(password, "utf8") >= 12 &&
    Buffer.byteLength(password, "utf8") <= 72;
}

export const clientPortalLogin: RequestHandler = async (req, res, next) => {
  const email = typeof req.body?.email === "string" ? req.body.email.trim() : "";
  const password = req.body?.password;
  if (
    !email ||
    email.length > 255 ||
    typeof password !== "string" ||
    password.length === 0 ||
    password.length > 1024
  ) {
    res.status(400).json({ error: "Ingresá un correo y contraseña válidos." });
    return;
  }
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    next(new Error("JWT_SECRET no está configurado."));
    return;
  }

  try {
    const result = await pool.query<{
      account_id: string;
      tenant_id: string;
      client_id: string;
      client_name: string;
      password_hash: string;
    }>(
      `SELECT account.id AS account_id, account.tenant_id, account.client_id,
              customer.client_name, account.password_hash
       FROM client_portal_accounts account
       JOIN clients customer
         ON customer.id = account.client_id
        AND customer.tenant_id = account.tenant_id
       WHERE lower(account.email) = lower($1)
         AND account.is_active = TRUE
         AND customer.is_portal_enabled = TRUE`,
      [email],
    );
    const account = result.rows[0];
    if (!account || !(await bcrypt.compare(password, account.password_hash))) {
      res.status(401).json({ error: "Correo o contraseña incorrectos." });
      return;
    }

    const token = jwt.sign(
      {
        tenant_id: account.tenant_id,
        client_id: account.client_id,
        client_portal: true,
      },
      secret,
      { subject: account.account_id, expiresIn: "8h" },
    );
    res.status(200).json({
      token,
      expires_in_seconds: 28800,
      client: { id: account.client_id, name: account.client_name },
    });
  } catch (error) {
    next(error);
  }
};

export const authenticateClientPortal: RequestHandler = (req, res, next) => {
  const authorization = req.header("authorization");
  const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
  const secret = process.env.JWT_SECRET;
  if (!token || !secret) {
    res.status(401).json({ error: "Se requiere autenticación del portal de clientes." });
    return;
  }
  try {
    const payload = jwt.verify(token, secret);
    if (
      typeof payload === "string" ||
      typeof payload.sub !== "string" ||
      !uuidPattern.test(payload.sub) ||
      typeof payload.tenant_id !== "string" ||
      !uuidPattern.test(payload.tenant_id) ||
      typeof payload.client_id !== "string" ||
      !uuidPattern.test(payload.client_id) ||
      payload.client_portal !== true
    ) {
      res.status(401).json({ error: "El token del portal no es válido." });
      return;
    }
    res.locals.clientPortalIdentity = {
      tenantId: payload.tenant_id,
      clientId: payload.client_id,
      accountId: payload.sub,
    } satisfies ClientPortalIdentity;
    next();
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError) {
      res.status(401).json({ error: "El token del portal no es válido." });
      return;
    }
    next(error);
  }
};

export const getClientPortalAccount: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const clientId = req.params.clientId;
  if (!authenticatedUser || typeof clientId !== "string" || !uuidPattern.test(clientId)) {
    res.status(authenticatedUser ? 400 : 401).json({ error: "El cliente no es válido." });
    return;
  }
  try {
    const result = await pool.query(
      `SELECT email, is_active, created_at, updated_at
       FROM client_portal_accounts
       WHERE tenant_id = $1 AND client_id = $2`,
      [authenticatedUser.tenantId, clientId],
    );
    res.status(200).json({ account: result.rows[0] ?? null });
  } catch (error) {
    next(error);
  }
};

export const saveClientPortalAccount: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const clientId = req.params.clientId;
  const email = typeof req.body?.email === "string"
    ? req.body.email.trim().toLowerCase()
    : "";
  const password = req.body?.password;
  const isActive = req.body?.is_active;
  if (
    !authenticatedUser ||
    typeof clientId !== "string" ||
    !uuidPattern.test(clientId) ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    email.length > 255 ||
    (password !== undefined && !isValidPassword(password)) ||
    typeof isActive !== "boolean"
  ) {
    res.status(authenticatedUser ? 400 : 401).json({
      error: authenticatedUser
        ? "Ingresá un correo, estado y contraseña válida (12 a 72 bytes; obligatoria al crear)."
        : "Se requiere autenticación.",
    });
    return;
  }

  try {
    const existing = await pool.query(
      `SELECT account.id
       FROM client_portal_accounts account
       JOIN clients customer
         ON customer.id = account.client_id
        AND customer.tenant_id = account.tenant_id
       WHERE account.tenant_id = $1 AND account.client_id = $2`,
      [authenticatedUser.tenantId, clientId],
    );
    if (!existing.rowCount && !isValidPassword(password)) {
      res.status(400).json({
        error: "Definí una contraseña de entre 12 y 72 bytes para crear el acceso.",
      });
      return;
    }

    const client = await pool.query(
      `SELECT 1 FROM clients
       WHERE id = $1 AND tenant_id = $2`,
      [clientId, authenticatedUser.tenantId],
    );
    if (client.rowCount !== 1) {
      res.status(404).json({ error: "Cliente no encontrado en esta empresa." });
      return;
    }

    const passwordHash = isValidPassword(password)
      ? await bcrypt.hash(password, 12)
      : null;
    const saved = await pool.query(
      `INSERT INTO client_portal_accounts
         (tenant_id, client_id, email, password_hash, is_active)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (client_id) DO UPDATE
       SET email = EXCLUDED.email,
           password_hash = COALESCE($4, client_portal_accounts.password_hash),
           is_active = EXCLUDED.is_active,
           updated_at = CURRENT_TIMESTAMP
       WHERE client_portal_accounts.tenant_id = $1
       RETURNING email, is_active, created_at, updated_at`,
      [
        authenticatedUser.tenantId,
        clientId,
        email,
        passwordHash,
        isActive,
      ],
    );
    if (saved.rowCount !== 1) {
      res.status(404).json({ error: "Cliente no encontrado en esta empresa." });
      return;
    }
    res.status(200).json({ account: saved.rows[0] });
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "23505"
    ) {
      res.status(409).json({
        error: "Ese correo ya está asociado a una cuenta del portal.",
      });
      return;
    }
    next(error);
  }
};

async function getActivePortalAccount(
  identity: ClientPortalIdentity,
): Promise<boolean> {
  const result = await pool.query(
    `SELECT 1
     FROM client_portal_accounts account
     JOIN clients customer
       ON customer.id = account.client_id
      AND customer.tenant_id = account.tenant_id
     WHERE account.id = $1 AND account.tenant_id = $2
       AND account.client_id = $3
       AND account.is_active = TRUE
       AND customer.is_portal_enabled = TRUE`,
    [identity.accountId, identity.tenantId, identity.clientId],
  );
  return result.rowCount === 1;
}

export const getClientPortalDeliveries: RequestHandler = async (_req, res, next) => {
  const identity = res.locals.clientPortalIdentity as ClientPortalIdentity | undefined;
  if (!identity) {
    res.status(401).json({ error: "Se requiere autenticación del portal de clientes." });
    return;
  }
  try {
    if (!(await getActivePortalAccount(identity))) {
      res.status(401).json({ error: "El acceso al portal está deshabilitado." });
      return;
    }
    const result = await pool.query(
      `SELECT rem.remito_number,
              event.status,
              event.event_timestamp_utc AS delivered_at,
              COALESCE(warehouse.branch_name, rem.address) AS destination,
              '/api/client-portal/evidence/' ||
                regexp_replace(event.pdf_report_url, '^.*/', '') AS pdf_url
       FROM remitos rem
       LEFT JOIN client_warehouses warehouse
         ON warehouse.id = rem.client_warehouse_id
       JOIN LATERAL (
         SELECT delivery.status, delivery.event_timestamp_utc,
                delivery.pdf_report_url
         FROM delivery_events delivery
         WHERE delivery.tenant_id = rem.tenant_id
           AND delivery.remito_id = rem.id
           AND delivery.pdf_report_url IS NOT NULL
         ORDER BY delivery.event_timestamp_utc DESC, delivery.id DESC
         LIMIT 1
       ) event ON TRUE
       WHERE rem.tenant_id = $1
         AND COALESCE(rem.client_id, warehouse.client_id) = $2
       ORDER BY event.event_timestamp_utc DESC, rem.remito_number
       LIMIT 500`,
      [identity.tenantId, identity.clientId],
    );
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({ deliveries: result.rows });
  } catch (error) {
    next(error);
  }
};

export const downloadClientPortalEvidence: RequestHandler = async (req, res, next) => {
  const identity = res.locals.clientPortalIdentity as ClientPortalIdentity | undefined;
  const filename = req.params.filename;
  if (
    !identity ||
    typeof filename !== "string" ||
    !evidenceFilenamePattern.test(filename)
  ) {
    res.status(404).json({ error: "Comprobante no encontrado." });
    return;
  }
  try {
    if (!(await getActivePortalAccount(identity))) {
      res.status(401).json({ error: "El acceso al portal está deshabilitado." });
      return;
    }
    const evidence = await pool.query(
      `SELECT 1
       FROM delivery_events delivery
       JOIN remitos rem
         ON rem.id = delivery.remito_id AND rem.tenant_id = delivery.tenant_id
       LEFT JOIN client_warehouses warehouse
         ON warehouse.id = rem.client_warehouse_id
       WHERE delivery.tenant_id = $1
         AND COALESCE(rem.client_id, warehouse.client_id) = $2
         AND delivery.pdf_report_url = $3
       LIMIT 1`,
      [
        identity.tenantId,
        identity.clientId,
        `/api/deliveries/evidence/${encodeURIComponent(filename)}`,
      ],
    );
    if (evidence.rowCount !== 1) {
      res.status(404).json({ error: "Comprobante no encontrado." });
      return;
    }

    await access(path.join(evidenceDirectory, filename));
    res.setHeader("Cache-Control", "private, no-store");
    res.type("application/pdf").download(
      path.join(evidenceDirectory, filename),
      filename,
      (error) => {
        if (error && !res.headersSent) {
          next(error);
        }
      },
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      res.status(404).json({ error: "Comprobante no encontrado." });
      return;
    }
    next(error);
  }
};
