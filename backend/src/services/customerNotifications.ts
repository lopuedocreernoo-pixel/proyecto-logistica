import { createHash, randomBytes } from "node:crypto";
import type { PoolClient } from "pg";
import pool from "../config/db";

interface NotificationConfiguration {
  accountSid: string;
  authToken: string;
  smsFrom: string;
  whatsappFrom: string;
  publicWebUrl: string;
}

interface CustomerStop {
  client_id: string;
  client_name: string;
  phone: string | null;
  channel: "whatsapp" | "sms";
  opted_in: boolean;
  remito_numbers: string[];
}

interface NotificationJob {
  id: string;
  channel: "whatsapp" | "sms";
  recipient: string;
  notification_type: "route_started" | "next_stop";
  payload: Record<string, unknown>;
}

function getConfiguration(): NotificationConfiguration | undefined {
  const accountSid = process.env.TWILIO_ACCOUNT_SID?.trim();
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  const smsFrom = process.env.TWILIO_SMS_FROM?.trim();
  const whatsappFrom = process.env.TWILIO_WHATSAPP_FROM?.trim();
  const publicWebUrl = process.env.PUBLIC_WEB_URL?.trim().replace(/\/+$/, "");

  if (!accountSid || !authToken || !publicWebUrl) return undefined;
  let url: URL;
  try {
    url = new URL(publicWebUrl);
  } catch {
    throw new Error("PUBLIC_WEB_URL debe ser una URL válida.");
  }
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("PUBLIC_WEB_URL debe ser una URL base HTTP(S) sin credenciales ni query.");
  }
  if (url.protocol !== "https:" && process.env.NODE_ENV === "production") {
    throw new Error("PUBLIC_WEB_URL debe usar HTTPS en producción.");
  }
  return {
    accountSid,
    authToken,
    smsFrom: smsFrom ?? "",
    whatsappFrom: whatsappFrom ?? "",
    publicWebUrl,
  };
}

export async function createRouteStartedCustomerAlerts(
  client: PoolClient,
  tenantId: string,
  routeId: string,
): Promise<void> {
  const routeResult = await client.query<{ company_name: string }>(
    `SELECT tenant.company_name
     FROM routes route
     JOIN tenants tenant ON tenant.id = route.tenant_id
     WHERE route.id = $1 AND route.tenant_id = $2`,
    [routeId, tenantId],
  );
  if (routeResult.rowCount !== 1) return;

  const stops = await client.query<CustomerStop>(
    `SELECT customer.id AS client_id,
            customer.client_name,
            customer.notification_phone AS phone,
            customer.notification_channel AS channel,
            customer.notification_opt_in AS opted_in,
            array_agg(rem.remito_number ORDER BY rem.stop_order NULLS LAST,
                      rem.created_at, rem.remito_number) AS remito_numbers
     FROM remitos rem
     LEFT JOIN client_warehouses warehouse
       ON warehouse.id = rem.client_warehouse_id
     JOIN clients customer
       ON customer.id = COALESCE(rem.client_id, warehouse.client_id)
      AND customer.tenant_id = rem.tenant_id
     WHERE rem.route_id = $1 AND rem.tenant_id = $2
     GROUP BY customer.id`,
    [routeId, tenantId],
  );

  for (const stop of stops.rows) {
    if (!stop.opted_in || !stop.phone) continue;

    const rawToken = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(rawToken).digest("hex");
    await client.query(
      `INSERT INTO route_tracking_links
         (tenant_id, route_id, client_id, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP + INTERVAL '7 days')
       ON CONFLICT (route_id, client_id) DO NOTHING`,
      [tenantId, routeId, stop.client_id, tokenHash],
    );

    await client.query(
      `INSERT INTO customer_notification_outbox
         (tenant_id, route_id, client_id, notification_type, channel,
          recipient, payload)
       VALUES ($1, $2, $3, 'route_started', $4, $5, $6)
       ON CONFLICT (route_id, client_id, notification_type, stop_key) DO NOTHING`,
      [
        tenantId,
        routeId,
        stop.client_id,
        stop.channel,
        stop.phone,
        JSON.stringify({
          client_name: stop.client_name,
          company_name: routeResult.rows[0].company_name,
          remito_numbers: stop.remito_numbers,
          tracking_token: rawToken,
        }),
      ],
    );
  }
}

export async function queueNextStopCustomerAlert(
  client: PoolClient,
  tenantId: string,
  routeId: string,
  stop: {
    stopKey: string;
    clientId: string;
    clientName: string;
    phone: string;
    channel: "whatsapp" | "sms";
    remitoNumbers: string[];
    estimatedMinutes: number;
  },
): Promise<void> {
  const routeStarted = await client.query<{ tracking_token: string }>(
    `SELECT started.payload->>'tracking_token' AS tracking_token
     FROM customer_notification_outbox started
     JOIN route_tracking_links link
       ON link.route_id = started.route_id
      AND link.client_id = started.client_id
     WHERE started.route_id = $1 AND started.client_id = $2
       AND started.notification_type = 'route_started'
       AND link.expires_at > CURRENT_TIMESTAMP
     ORDER BY started.created_at
     LIMIT 1`,
    [routeId, stop.clientId],
  );
  if (!routeStarted.rows[0]?.tracking_token) return;

  await client.query(
    `INSERT INTO customer_notification_outbox
       (tenant_id, route_id, client_id, notification_type, stop_key,
        channel, recipient, payload)
     VALUES ($1, $2, $3, 'next_stop', $4, $5, $6, $7)
     ON CONFLICT (route_id, client_id, notification_type, stop_key) DO NOTHING`,
    [
      tenantId,
      routeId,
      stop.clientId,
      stop.stopKey,
      stop.channel,
      stop.phone,
      JSON.stringify({
        client_name: stop.clientName,
        remito_numbers: stop.remitoNumbers,
        estimated_minutes: stop.estimatedMinutes,
        tracking_token: routeStarted.rows[0].tracking_token,
      }),
    ],
  );
}

function getMessage(job: NotificationJob, publicWebUrl: string): string {
  const trackingToken = job.payload.tracking_token;
  if (typeof trackingToken !== "string" || !trackingToken) {
    throw new Error("La notificación no contiene un enlace de seguimiento.");
  }
  const clientName = String(job.payload.client_name ?? "cliente");
  const remitoNumbers = Array.isArray(job.payload.remito_numbers)
    ? job.payload.remito_numbers.map(String).join(", ")
    : "";
  const trackingUrl = `${publicWebUrl}/tracking/${encodeURIComponent(trackingToken)}`;

  if (job.notification_type === "route_started") {
    const companyName = String(job.payload.company_name ?? "tu proveedor");
    return `Tu pedido ${remitoNumbers ? `Remito ${remitoNumbers}` : ""} de ${companyName} va en camino. Seguí el camión en vivo aquí: ${trackingUrl}`;
  }

  const estimatedMinutes = Number(job.payload.estimated_minutes);
  const eta = Number.isFinite(estimatedMinutes) && estimatedMinutes > 0
    ? ` aproximadamente en ${estimatedMinutes} minutos`
    : " próximamente";
  return `Atención ${clientName}: tu pedido${remitoNumbers ? ` (Remito ${remitoNumbers})` : ""} llegará${eta}. Por favor, prepará la dársena. Seguimiento: ${trackingUrl}`;
}

async function sendWithTwilio(
  configuration: NotificationConfiguration,
  job: NotificationJob,
): Promise<string> {
  const from = job.channel === "whatsapp"
    ? configuration.whatsappFrom
    : configuration.smsFrom;
  if (!from) throw new Error(`Falta configurar el remitente Twilio para ${job.channel}.`);

  const recipient = job.channel === "whatsapp" && !job.recipient.startsWith("whatsapp:")
    ? `whatsapp:${job.recipient}`
    : job.recipient;
  const sender = job.channel === "whatsapp" && !from.startsWith("whatsapp:")
    ? `whatsapp:${from}`
    : from;
  const body = new URLSearchParams({ From: sender, To: recipient });
  body.set("Body", getMessage(job, configuration.publicWebUrl));

  const response = await fetch(
    `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(configuration.accountSid)}/Messages.json`,
    {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(
          `${configuration.accountSid}:${configuration.authToken}`,
        ).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body,
      signal: AbortSignal.timeout(20_000),
    },
  );
  const responseBody = await response.json() as { sid?: string };
  if (!response.ok || !responseBody.sid) {
    throw new Error(`Twilio rechazó la notificación (HTTP ${response.status}).`);
  }
  return responseBody.sid;
}

export async function processCustomerNotificationOutbox(): Promise<void> {
  await pool.query(
    `DELETE FROM route_live_positions position
     USING routes route
     WHERE route.id = position.route_id
       AND (
         route.status IN ('completada', 'cancelada')
         OR position.captured_at < CURRENT_TIMESTAMP - INTERVAL '7 days'
       )`,
  );
  await pool.query(
    `UPDATE customer_notification_outbox job
     SET status = CASE WHEN job.status = 'sent' THEN 'sent' ELSE 'expired' END,
         payload = job.payload - 'tracking_token',
         lease_expires_at = NULL,
         last_error = CASE WHEN job.status = 'sent' THEN job.last_error
                           ELSE 'El enlace de seguimiento expiró antes del envío.' END
     WHERE job.payload ? 'tracking_token'
       AND (job.status <> 'processing'
            OR job.lease_expires_at < CURRENT_TIMESTAMP)
       AND NOT EXISTS (
         SELECT 1
         FROM route_tracking_links link
         WHERE link.route_id = job.route_id
           AND link.client_id = job.client_id
           AND link.expires_at > CURRENT_TIMESTAMP
       )`,
  );
  const configuration = getConfiguration();
  if (!configuration) return;

  for (let processed = 0; processed < 10; processed++) {
    const claimed = await pool.query<NotificationJob>(
      `WITH candidate AS (
         SELECT id
         FROM customer_notification_outbox
         WHERE (status = 'pending' AND next_attempt_at <= CURRENT_TIMESTAMP)
            OR (status = 'processing' AND lease_expires_at < CURRENT_TIMESTAMP)
         ORDER BY next_attempt_at, created_at
         LIMIT 1
         FOR UPDATE SKIP LOCKED
       )
       UPDATE customer_notification_outbox job
       SET status = 'processing',
           lease_expires_at = CURRENT_TIMESTAMP + INTERVAL '2 minutes',
           last_attempt_at = CURRENT_TIMESTAMP
       FROM candidate
       WHERE job.id = candidate.id
       RETURNING job.id, job.channel, job.recipient, job.notification_type,
                 job.payload`,
    );
    const job = claimed.rows[0];
    if (!job) return;

    try {
      const providerMessageId = await sendWithTwilio(configuration, job);
      await pool.query(
        `UPDATE customer_notification_outbox
         SET status = 'sent', sent_at = CURRENT_TIMESTAMP,
             provider_message_id = $2, lease_expires_at = NULL,
             last_error = NULL
         WHERE id = $1 AND status = 'processing'`,
        [job.id, providerMessageId],
      );
    } catch (error) {
      await pool.query(
        `UPDATE customer_notification_outbox
         SET status = 'pending',
             attempt_count = attempt_count + 1,
             next_attempt_at = CURRENT_TIMESTAMP +
               make_interval(secs => LEAST(21600, 60 * power(2, LEAST(attempt_count, 8)))::int),
             lease_expires_at = NULL,
             last_error = $2
         WHERE id = $1 AND status = 'processing'`,
        [
          job.id,
          error instanceof Error ? error.message.slice(0, 4000) : String(error),
        ],
      );
      console.error(`No se pudo enviar la notificación al cliente ${job.id}; se reintentará.`, error);
      return;
    }
  }
}
