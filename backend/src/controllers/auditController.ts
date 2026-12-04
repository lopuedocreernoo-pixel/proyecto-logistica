import type { RequestHandler } from "express";
import type { PoolClient } from "pg";
import pool from "../config/db";
import {
  persistDispatchControlAnswers,
  validateOperationalControlAnswers,
} from "../services/operationalControls";
import { canCompleteSecondDispatchControl } from "../services/dispatchAuditRules";
import {
  createRouteStartedCustomerAlerts,
  processCustomerNotificationOutbox,
} from "../services/customerNotifications";
import { isDocumentValidOnDate } from "../services/documentValidity";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const maximumObservationLength = 2000;

interface ExistingAudit {
  id: string;
  audit_mode: string;
  first_control_user_id: string | null;
  status: string | null;
}

interface CargoVerificationInput {
  remito_ids: string[];
  load_condition_ok: true;
}

async function persistCargoVerification(
  client: PoolClient,
  auditId: string,
  stage: "first" | "second",
  userId: string,
  remitoSnapshot: Array<{ id: string; remito_number: string; weight_kg: string }>,
): Promise<void> {
  await client.query(
    `INSERT INTO dispatch_audit_cargo_verifications
      (dispatch_audit_id, stage, operator_user_id, remito_snapshot, load_condition_ok)
     VALUES ($1, $2, $3, $4::jsonb, TRUE)`,
    [auditId, stage, userId, JSON.stringify(remitoSnapshot)],
  );
}

export const processDispatchAudit: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const {
    tenant_id: requestedTenantId,
    route_id: routeId,
    user_id: requestedUserId,
    observations,
    control_values: controlValues,
    cargo_verification: cargoVerification,
  } = req.body ?? {};

  if (
    !authenticatedUser ||
    !authenticatedUser.userId ||
    (requestedTenantId !== undefined &&
      requestedTenantId !== authenticatedUser.tenantId) ||
    typeof routeId !== "string" ||
    !uuidPattern.test(routeId) ||
    (requestedUserId !== undefined && requestedUserId !== authenticatedUser.userId) ||
    (observations !== undefined &&
      observations !== null &&
      (typeof observations !== "string" ||
        observations.length > maximumObservationLength))
  ) {
    res.status(400).json({
      error:
        'Datos inválidos. Se requieren tenant_id, route_id y audit_mode ("control_unico" o "doble_control").',
    });
    return;
  }

  if (
    typeof cargoVerification !== "object" ||
    cargoVerification === null ||
    !Array.isArray(cargoVerification.remito_ids) ||
    cargoVerification.remito_ids.length === 0 ||
    cargoVerification.remito_ids.some(
      (id: unknown) => typeof id !== "string" || !uuidPattern.test(id),
    ) ||
    new Set(cargoVerification.remito_ids).size !== cargoVerification.remito_ids.length ||
    cargoVerification.load_condition_ok !== true
  ) {
    res.status(400).json({
      error: "Verificá cada remito y su peso, y confirmá el estado general de la carga.",
    });
    return;
  }
  const validatedCargoVerification = cargoVerification as CargoVerificationInput;

  const tenantId = authenticatedUser.tenantId;
  const userId = authenticatedUser.userId;
  const normalizedObservations =
    typeof observations === "string" && observations.trim()
      ? observations.trim()
      : null;
  let client: PoolClient | undefined;
  let transactionStarted = false;

  try {
    client = await pool.connect();
    await client.query("BEGIN");
    transactionStarted = true;

    const [cargoControlValidation, dockControlValidation] = await Promise.all([
      validateOperationalControlAnswers(client, tenantId, "cargo", controlValues),
      validateOperationalControlAnswers(
        client,
        tenantId,
        "dock",
        req.body?.dock_control_values,
      ),
    ]);
    const controlError = cargoControlValidation.error ?? dockControlValidation.error;
    if (controlError) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(400).json({ error: controlError });
      return;
    }
    const controlAnswers = [
      ...cargoControlValidation.answers,
      ...dockControlValidation.answers,
    ];

    const route = await client.query<{
      scheduled_date: string;
      vtv_expiration_date: string | null;
      insurance_expiration_date: string | null;
      license_expiration_date: string | null;
    }>(
      `SELECT r.scheduled_date::text,
              v.vtv_expiration_date::text,
              v.insurance_expiration_date::text,
              COALESCE(profile.license_expiration::text,
                       driver.driver_license_expiration_date::text)
                AS license_expiration_date
       FROM routes r
       JOIN vehicles v ON v.id = r.vehicle_id AND v.tenant_id = r.tenant_id
       JOIN users driver ON driver.id = r.driver_id AND driver.tenant_id = r.tenant_id
       LEFT JOIN drivers profile
         ON profile.user_id = driver.id AND profile.tenant_id = driver.tenant_id
       WHERE r.id = $1 AND r.tenant_id = $2
       FOR UPDATE OF r, v, driver`,
      [routeId, tenantId],
    );
    if (route.rowCount !== 1) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(404).json({ error: "Hoja de ruta no encontrada en esta empresa." });
      return;
    }
    const routeRemitos = await client.query<{
      id: string;
      remito_number: string;
      weight_kg: string;
    }>(
      `SELECT id, remito_number, weight_kg::text AS weight_kg
       FROM remitos
       WHERE route_id = $1 AND tenant_id = $2
       ORDER BY stop_order NULLS LAST, id`,
      [routeId, tenantId],
    );
    const expectedRemitoIds = routeRemitos.rows.map((remito) => remito.id).sort();
    const checkedRemitoIds = [...validatedCargoVerification.remito_ids].sort();
    if (
      expectedRemitoIds.length === 0 ||
      expectedRemitoIds.length !== checkedRemitoIds.length ||
      expectedRemitoIds.some((id, index) => id !== checkedRemitoIds[index])
    ) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({
        error: "La lista de remitos de la ruta cambió. Actualizá el control y verificá nuevamente la mercadería.",
      });
      return;
    }
    const routeDocuments = route.rows[0];
    const invalidDocuments = [
      !isDocumentValidOnDate(routeDocuments.vtv_expiration_date, routeDocuments.scheduled_date)
        ? "La VTV no está vigente para la fecha del viaje."
        : "",
      !isDocumentValidOnDate(routeDocuments.insurance_expiration_date, routeDocuments.scheduled_date)
        ? "El seguro no está vigente para la fecha del viaje."
        : "",
      !isDocumentValidOnDate(routeDocuments.license_expiration_date, routeDocuments.scheduled_date)
        ? "La licencia del chofer no está vigente para la fecha del viaje."
        : "",
    ].filter(Boolean);
    if (invalidDocuments.length > 0) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({
        error: "No se puede aprobar la salida: hay documentos vencidos o sin vencimiento informado.",
        errores_bloqueantes: invalidDocuments,
      });
      return;
    }

    const pendingRemitoAdjustments = await client.query(
      `SELECT 1
       FROM dock_remito_adjustments
       WHERE tenant_id = $1 AND route_id = $2 AND status = 'pending'
       LIMIT 1`,
      [tenantId, routeId],
    );
    if (pendingRemitoAdjustments.rowCount) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({
        error: "Hay correcciones de remitos pendientes de confirmar antes de completar la auditoría.",
      });
      return;
    }

    const activeNonconformity = await client.query(
      `SELECT 1
       FROM dock_nonconformity_reports report
       JOIN routes current_route
         ON current_route.id = report.route_id
        AND current_route.tenant_id = report.tenant_id
       WHERE report.tenant_id = $1 AND report.route_id = $2
         AND report.id = (
           SELECT latest.id
           FROM dock_nonconformity_reports latest
           WHERE latest.tenant_id = $1 AND latest.route_id = $2
           ORDER BY latest.created_at DESC, latest.id DESC
           LIMIT 1
         )
         AND (
           (
             report.vehicle_id = current_route.vehicle_id
             AND (NOT report.vtv_valid OR NOT report.insurance_valid)
           )
           OR (
             report.driver_user_id = current_route.driver_id
             AND NOT report.license_valid
           )
         )
       LIMIT 1`,
      [tenantId, routeId],
    );
    if (activeNonconformity.rowCount) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({
        error: "La hoja de ruta está bloqueada por una no conformidad legal. Reemplazá el recurso rechazado antes de auditar.",
      });
      return;
    }

    const configuredMode = await client.query<{ audit_mode: string }>(
      `SELECT CASE
                WHEN COALESCE(bool_or(c.dispatch_control_mode = 'doble_control'), FALSE)
                  THEN 'doble_control'
                ELSE 'control_unico'
              END AS audit_mode
       FROM remitos rem
       LEFT JOIN clients c
         ON c.tenant_id = rem.tenant_id
        AND (
          c.id = rem.client_id
          OR (
            rem.client_id IS NULL
            AND lower(btrim(c.client_name)) = lower(btrim(rem.client_name))
          )
        )
       WHERE rem.route_id = $1 AND rem.tenant_id = $2`,
      [routeId, tenantId],
    );
    const routeConfiguredMode = configuredMode.rows[0]?.audit_mode ?? "control_unico";

    const user = await client.query(
      "SELECT 1 FROM users WHERE id = $1 AND tenant_id = $2",
      [userId, tenantId],
    );
    if (user.rowCount !== 1) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(403).json({ error: "El usuario autenticado no pertenece a esta empresa." });
      return;
    }

    const existingResult = await client.query<ExistingAudit>(
      `SELECT id, audit_mode, first_control_user_id, status
       FROM dispatch_audits
       WHERE route_id = $1 AND tenant_id = $2
         AND status <> 'rechazado'
       ORDER BY created_at DESC
       FOR UPDATE`,
      [routeId, tenantId],
    );
    const existingAudit = existingResult.rows[0];
    const auditMode = existingAudit?.audit_mode ?? routeConfiguredMode;

    if (auditMode === "control_unico") {
      if (existingAudit) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        res.status(409).json({
          error: "Esta hoja de ruta ya cuenta con un registro de auditoría.",
        });
        return;
      }

      const newAudit = await client.query<{ id: string; status: string }>(
        `INSERT INTO dispatch_audits
          (tenant_id, route_id, audit_mode, first_control_user_id,
           first_control_completed_at, status, observations)
         VALUES ($1, $2, 'control_unico', $3, CURRENT_TIMESTAMP, 'aprobado', $4)
         RETURNING id, status`,
        [
          tenantId,
          routeId,
          userId,
          normalizedObservations ?? "Control único aprobado.",
        ],
      );
      await persistDispatchControlAnswers(
        client,
        newAudit.rows[0].id,
        controlAnswers,
        "first",
      );
      await persistCargoVerification(
        client,
        newAudit.rows[0].id,
        "first",
        userId,
        routeRemitos.rows,
      );
      const routeStarted = await client.query(
        `UPDATE routes
         SET status = 'en_curso'
         WHERE id = $1 AND tenant_id = $2 AND status = 'planificada'
         RETURNING id`,
        [routeId, tenantId],
      );
      if (routeStarted.rowCount === 1) {
        await client.query(
          `INSERT INTO route_status_events
            (tenant_id, route_id, from_status, to_status, changed_by, reason)
           VALUES ($1, $2, 'planificada', 'en_curso', $3, 'Control de despacho aprobado.')`,
          [tenantId, routeId, userId],
        );
      }
      await createRouteStartedCustomerAlerts(client, tenantId, routeId);

      await client.query("COMMIT");
      transactionStarted = false;
      setImmediate(() => {
        void processCustomerNotificationOutbox().catch((error: unknown) => {
          console.error("No se pudieron procesar notificaciones de inicio de ruta:", error);
        });
      });
      res.status(200).json({
        success: true,
        message: "Control único completado y aprobado con éxito.",
        audit_id: newAudit.rows[0].id,
        status: newAudit.rows[0].status,
      });
      return;
    }

    if (!existingAudit) {
      const firstAudit = await client.query<{ id: string; status: string }>(
        `INSERT INTO dispatch_audits
          (tenant_id, route_id, audit_mode, first_control_user_id,
           first_control_completed_at, status, observations)
         VALUES ($1, $2, 'doble_control', $3, CURRENT_TIMESTAMP,
                 'en_espera_segundo_control', $4)
         RETURNING id, status`,
        [
          tenantId,
          routeId,
          userId,
          normalizedObservations ?? "Primer control registrado.",
        ],
      );
      await persistDispatchControlAnswers(
        client,
        firstAudit.rows[0].id,
        controlAnswers,
        "first",
      );
      await persistCargoVerification(
        client,
        firstAudit.rows[0].id,
        "first",
        userId,
        routeRemitos.rows,
      );

      await client.query("COMMIT");
      transactionStarted = false;
      res.status(200).json({
        success: true,
        message:
          "Primer control registrado. La carga queda pendiente de la verificación de un segundo operador.",
        audit_id: firstAudit.rows[0].id,
        status: firstAudit.rows[0].status,
      });
      return;
    }

    if (existingAudit.audit_mode !== "doble_control") {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({
        error: "Esta hoja de ruta ya tiene una auditoría de otro modo.",
      });
      return;
    }

    if (existingAudit.status === "aprobado") {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({
        error: "Esta auditoría ya fue completada y aprobada por completo.",
      });
      return;
    }

    if (existingAudit.status !== "en_espera_segundo_control") {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({
        error: "La auditoría no está esperando un segundo control.",
      });
      return;
    }

    if (
      !canCompleteSecondDispatchControl(
        existingAudit.first_control_user_id,
        userId,
      )
    ) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(422).json({
        error:
          "BLOQUEO DE SEGURIDAD (ANTI-FRAUDE): El segundo control debe ser realizado por un usuario distinto al primero.",
      });
      return;
    }

    const firstCargoVerification = await client.query<{
      remito_snapshot: Array<{ id: string; remito_number: string; weight_kg: string }>;
    }>(
      `SELECT remito_snapshot
       FROM dispatch_audit_cargo_verifications
       WHERE dispatch_audit_id = $1 AND stage = 'first'`,
      [existingAudit.id],
    );
    const normalizeRemitoSnapshot = (
      remitos: Array<{ id: string; remito_number: string; weight_kg: string }>,
    ) =>
      [...remitos]
        .sort((left, right) => left.id.localeCompare(right.id))
        .map(({ id, remito_number, weight_kg }) => ({
          id,
          remito_number,
          weight_kg: String(weight_kg),
        }));
    if (
      firstCargoVerification.rowCount === 1 &&
      JSON.stringify(normalizeRemitoSnapshot(firstCargoVerification.rows[0].remito_snapshot)) !==
        JSON.stringify(normalizeRemitoSnapshot(routeRemitos.rows))
    ) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({
        error: "La mercadería cambió después del primer control. Iniciá nuevamente la verificación de la carga.",
      });
      return;
    }

    const updatedAudit = await client.query<{ id: string; status: string }>(
      `UPDATE dispatch_audits
       SET second_control_user_id = $1,
           second_control_completed_at = CURRENT_TIMESTAMP,
           status = 'aprobado',
           observations = CONCAT_WS(' | ', NULLIF(observations, ''),
             CASE WHEN $2::text IS NULL THEN NULL
                  ELSE '2do Control: ' || $2::text END)
       WHERE id = $3 AND status = 'en_espera_segundo_control'
       RETURNING id, status`,
      [userId, normalizedObservations, existingAudit.id],
    );

    if (updatedAudit.rowCount !== 1) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({ error: "La auditoría cambió; volvé a consultar su estado." });
      return;
    }
    await persistDispatchControlAnswers(
      client,
      existingAudit.id,
      controlAnswers,
      "second",
    );
    await persistCargoVerification(
      client,
      existingAudit.id,
      "second",
      userId,
      routeRemitos.rows,
    );
    const routeStarted = await client.query(
      `UPDATE routes
       SET status = 'en_curso'
       WHERE id = $1 AND tenant_id = $2 AND status = 'planificada'
       RETURNING id`,
      [routeId, tenantId],
    );
    if (routeStarted.rowCount === 1) {
      await client.query(
        `INSERT INTO route_status_events
          (tenant_id, route_id, from_status, to_status, changed_by, reason)
         VALUES ($1, $2, 'planificada', 'en_curso', $3, 'Segundo control de despacho aprobado.')`,
        [tenantId, routeId, userId],
      );
    }
    await createRouteStartedCustomerAlerts(client, tenantId, routeId);

    await client.query("COMMIT");
    transactionStarted = false;
    setImmediate(() => {
      void processCustomerNotificationOutbox().catch((error: unknown) => {
        console.error("No se pudieron procesar notificaciones de inicio de ruta:", error);
      });
    });
    res.status(200).json({
      success: true,
      message:
        "Doble control completado con éxito. La carga fue validada por dos operadores distintos.",
      audit_id: updatedAudit.rows[0].id,
      status: updatedAudit.rows[0].status,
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
