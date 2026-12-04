import nodemailer, { type Transporter } from "nodemailer";
import type { PoolClient } from "pg";
import pool from "../config/db";

interface MailConfiguration {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  password: string;
  from: string;
  recipients: string[];
}

interface PendingAlert {
  id: string;
  period_start: string;
  monthly_limit: number;
  remitos_count: number;
  company_name: string;
  subdomain: string | null;
}

let transporter: Transporter | undefined;
let transporterKey: string | undefined;

export async function recordRemitoLimitAlert(
  client: PoolClient,
  tenantId: string,
  monthlyLimit: number,
  remitosCount: number,
): Promise<void> {
  if (remitosCount <= monthlyLimit) return;

  await client.query(
    `INSERT INTO remito_limit_alerts
      (tenant_id, period_start, monthly_limit, remitos_count)
     VALUES ($1, date_trunc('month', CURRENT_DATE)::date, $2, $3)
     ON CONFLICT (tenant_id, period_start) DO UPDATE
     SET remitos_count = GREATEST(
       remito_limit_alerts.remitos_count,
       EXCLUDED.remitos_count
     )
     WHERE remito_limit_alerts.status = 'pending'`,
    [tenantId, monthlyLimit, remitosCount],
  );
}

function getMailConfiguration(): MailConfiguration | undefined {
  const host = process.env.SMTP_HOST?.trim();
  const portValue = process.env.SMTP_PORT?.trim();
  const user = process.env.SMTP_USER?.trim();
  const password = process.env.SMTP_PASSWORD;
  const from = process.env.SMTP_FROM?.trim() || user;
  const recipients = (process.env.INTERNAL_ALERT_EMAILS ?? "")
    .split(/[;,]/)
    .map((email) => email.trim())
    .filter(Boolean);

  if (!host || !portValue || !user || !password || !from || recipients.length === 0) {
    return undefined;
  }

  const port = Number(portValue);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("SMTP_PORT debe ser un puerto válido.");
  }
  const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (
    !emailPattern.test(from) ||
    recipients.some((email) => !emailPattern.test(email))
  ) {
    throw new Error("SMTP_FROM o INTERNAL_ALERT_EMAILS contiene un correo inválido.");
  }

  return {
    host,
    port,
    secure: process.env.SMTP_SECURE === "true" || port === 465,
    user,
    password,
    from,
    recipients,
  };
}

function getTransport(configuration: MailConfiguration): Transporter {
  const key = JSON.stringify(configuration);
  if (!transporter || transporterKey !== key) {
    transporter = nodemailer.createTransport({
      host: configuration.host,
      port: configuration.port,
      secure: configuration.secure,
      auth: { user: configuration.user, pass: configuration.password },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
    transporterKey = key;
  }
  return transporter;
}

export function isRemitoLimitMailConfigured(): boolean {
  try {
    return getMailConfiguration() !== undefined;
  } catch (error) {
    console.error("La configuración SMTP no es válida; las alertas quedarán pendientes.", error);
    return false;
  }
}

export async function processPendingRemitoLimitAlerts(): Promise<void> {
  const configuration = getMailConfiguration();
  if (!configuration) return;

  const mailTransport = getTransport(configuration);

  for (let processed = 0; processed < 10; processed++) {
    const client = await pool.connect();
    let transactionStarted = false;
    let alert: PendingAlert | undefined;

    try {
      await client.query("BEGIN");
      transactionStarted = true;
      const result = await client.query<PendingAlert>(
        `SELECT alert.id,
                alert.period_start::text,
                alert.monthly_limit,
                alert.remitos_count,
                tenant.company_name,
                tenant.subdomain
         FROM remito_limit_alerts alert
         JOIN tenants tenant ON tenant.id = alert.tenant_id
         WHERE alert.status = 'pending'
         ORDER BY alert.created_at, alert.id
         LIMIT 1
         FOR UPDATE OF alert SKIP LOCKED`,
      );
      alert = result.rows[0];
      if (!alert) {
        await client.query("COMMIT");
        transactionStarted = false;
        return;
      }

      const period = alert.period_start.slice(0, 7);
      await mailTransport.sendMail({
        from: configuration.from,
        to: configuration.recipients,
        subject: `[Trackflow] Umbral mensual de remitos superado: ${alert.company_name}`,
        text: [
          "Alerta comercial interna de Trackflow.",
          "",
          `Empresa: ${alert.company_name}`,
          `Subdominio: ${alert.subdomain ?? "No informado"}`,
          `Período: ${period}`,
          `Umbral mensual contratado: ${alert.monthly_limit} remitos`,
          `Remitos procesados: ${alert.remitos_count}`,
          `Exceso sobre el umbral: ${alert.remitos_count - alert.monthly_limit}`,
          "",
          "La operación del cliente no fue bloqueada ni modificada.",
          "Revisar el caso internamente y conversar con el cliente antes de proponer cualquier cambio de plan.",
        ].join("\n"),
      });

      await client.query(
        `UPDATE remito_limit_alerts
         SET status = 'sent',
             attempt_count = attempt_count + 1,
             last_attempt_at = CURRENT_TIMESTAMP,
             sent_at = CURRENT_TIMESTAMP,
             last_error = NULL
         WHERE id = $1`,
        [alert.id],
      );
      await client.query("COMMIT");
      transactionStarted = false;
      console.info(
        `Alerta de volumen enviada para tenant ${alert.subdomain ?? alert.company_name}, período ${period}.`,
      );
    } catch (error) {
      if (transactionStarted) {
        try {
          await client.query("ROLLBACK");
          transactionStarted = false;
        } catch (rollbackError) {
          throw rollbackError;
        }
      }

      if (alert) {
        await pool.query(
          `UPDATE remito_limit_alerts
           SET attempt_count = attempt_count + 1,
               last_attempt_at = CURRENT_TIMESTAMP,
               last_error = $2
           WHERE id = $1 AND status = 'pending'`,
          [alert.id, error instanceof Error ? error.message.slice(0, 4000) : String(error)],
        );
        console.error(
          `No se pudo enviar alerta de volumen ${alert.id}; queda pendiente para reintento.`,
          error,
        );
        return;
      }
      throw error;
    } finally {
      client.release();
    }
  }
}
