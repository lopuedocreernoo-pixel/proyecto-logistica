import type { RequestHandler } from "express";
import type { PoolClient } from "pg";
import pool from "../config/db";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const maximumWeightOrVolume = 99_999_999.99;

interface CargoValues {
  weight_kg: number;
  packages_count: number;
  pallets_count: number;
  volume_m3: number;
}

function isCargoValues(value: unknown): value is CargoValues {
  if (typeof value !== "object" || value === null) return false;
  const cargo = value as Record<string, unknown>;
  return (
    typeof cargo.weight_kg === "number" &&
    Number.isFinite(cargo.weight_kg) &&
    cargo.weight_kg >= 0 &&
    cargo.weight_kg <= maximumWeightOrVolume &&
    typeof cargo.volume_m3 === "number" &&
    Number.isFinite(cargo.volume_m3) &&
    cargo.volume_m3 >= 0 &&
    cargo.volume_m3 <= maximumWeightOrVolume &&
    typeof cargo.packages_count === "number" &&
    Number.isInteger(cargo.packages_count) &&
    cargo.packages_count >= 0 &&
    cargo.packages_count <= 2_147_483_647 &&
    typeof cargo.pallets_count === "number" &&
    Number.isInteger(cargo.pallets_count) &&
    cargo.pallets_count >= 0 &&
    cargo.pallets_count <= 2_147_483_647
  );
}

function getCargoValues(row: {
  weight_kg: string | number | null;
  packages_count: number;
  pallets_count: number;
  volume_m3: string | number | null;
}): CargoValues {
  return {
    weight_kg: Number(row.weight_kg ?? 0),
    packages_count: row.packages_count,
    pallets_count: row.pallets_count,
    volume_m3: Number(row.volume_m3 ?? 0),
  };
}

export const createDockRemitoAdjustment: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const { route_id: routeId, remito_id: remitoId, values, reason } = req.body ?? {};

  if (
    !authenticatedUser?.userId ||
    typeof routeId !== "string" ||
    !uuidPattern.test(routeId) ||
    typeof remitoId !== "string" ||
    !uuidPattern.test(remitoId) ||
    !isCargoValues(values) ||
    typeof reason !== "string" ||
    reason.trim().length === 0 ||
    reason.trim().length > 2000
  ) {
    res.status(400).json({
      error: "Ingresá cantidades válidas y el motivo de la corrección del remito.",
    });
    return;
  }

  let client: PoolClient | undefined;
  let transactionStarted = false;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    transactionStarted = true;

    const route = await client.query<{ status: string }>(
      `SELECT status FROM routes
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
    if (route.rows[0].status !== "planificada") {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({
        error: "Solo se pueden corregir remitos antes de que la hoja de ruta salga del depósito.",
      });
      return;
    }

    const approvedAudit = await client.query(
      `SELECT 1 FROM dispatch_audits
       WHERE tenant_id = $1 AND route_id = $2 AND status = 'aprobado'
       LIMIT 1`,
      [authenticatedUser.tenantId, routeId],
    );
    if (approvedAudit.rowCount) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({ error: "La carga ya fue aprobada y no admite correcciones." });
      return;
    }

    const remito = await client.query<{
      id: string;
      weight_kg: string | null;
      packages_count: number;
      pallets_count: number;
      volume_m3: string | null;
    }>(
      `SELECT id, weight_kg::text, packages_count, pallets_count, volume_m3::text
       FROM remitos
       WHERE id = $1 AND route_id = $2 AND tenant_id = $3
       FOR UPDATE`,
      [remitoId, routeId, authenticatedUser.tenantId],
    );
    if (remito.rowCount !== 1) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(404).json({ error: "El remito no pertenece a esta hoja de ruta." });
      return;
    }

    const pending = await client.query(
      `SELECT 1 FROM dock_remito_adjustments
       WHERE remito_id = $1 AND status = 'pending'
       LIMIT 1`,
      [remitoId],
    );
    if (pending.rowCount) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({
        error: "Este remito ya tiene una corrección pendiente de confirmar.",
      });
      return;
    }

    const routeMode = await client.query<{ audit_mode: "control_unico" | "doble_control" }>(
      `SELECT CASE
                WHEN COALESCE(bool_or(client.dispatch_control_mode = 'doble_control'), FALSE)
                  THEN 'doble_control'
                ELSE 'control_unico'
              END AS audit_mode
       FROM remitos item
       LEFT JOIN clients client
         ON client.tenant_id = item.tenant_id
        AND (
          client.id = item.client_id
          OR (
            item.client_id IS NULL
            AND lower(btrim(client.client_name)) = lower(btrim(item.client_name))
          )
        )
       WHERE item.route_id = $1 AND item.tenant_id = $2`,
      [routeId, authenticatedUser.tenantId],
    );
    const mode = routeMode.rows[0]?.audit_mode ?? "control_unico";
    const original = getCargoValues(remito.rows[0]);
    const appliesImmediately = mode === "control_unico";

    if (appliesImmediately) {
      const updated = await client.query(
        `UPDATE remitos
         SET weight_kg = $3, packages_count = $4, pallets_count = $5, volume_m3 = $6
         WHERE id = $1 AND tenant_id = $2`,
        [
          remitoId,
          authenticatedUser.tenantId,
          values.weight_kg,
          values.packages_count,
          values.pallets_count,
          values.volume_m3,
        ],
      );
      if (updated.rowCount !== 1) {
        throw new Error("No se pudo guardar la corrección del remito.");
      }
    }

    const adjustment = await client.query<{ id: string }>(
      `INSERT INTO dock_remito_adjustments
         (tenant_id, route_id, remito_id, adjustment_mode, original_values,
          proposed_values, reason, status, requested_by, confirmed_by, confirmed_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8, $9, $10,
               CASE WHEN $10::uuid IS NULL THEN NULL ELSE CURRENT_TIMESTAMP END)
       RETURNING id`,
      [
        authenticatedUser.tenantId,
        routeId,
        remitoId,
        mode,
        JSON.stringify(original),
        JSON.stringify(values),
        reason.trim(),
        appliesImmediately ? "applied" : "pending",
        authenticatedUser.userId,
        appliesImmediately ? authenticatedUser.userId : null,
      ],
    );

    await client.query("COMMIT");
    transactionStarted = false;
    res.status(appliesImmediately ? 200 : 202).json({
      success: true,
      adjustment_id: adjustment.rows[0].id,
      status: appliesImmediately ? "applied" : "pending",
      message: appliesImmediately
        ? "Remito corregido y validado. Se guardó el valor anterior para auditoría."
        : "Corrección pendiente: otro operador debe confirmarla antes de aplicarla.",
    });
  } catch (error) {
    if (transactionStarted && client) await client.query("ROLLBACK");
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "23505"
    ) {
      res.status(409).json({
        error: "Este remito ya tiene una corrección pendiente de confirmar.",
      });
      return;
    }
    next(error);
  } finally {
    client?.release();
  }
};

export const approveDockRemitoAdjustment: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const adjustmentId =
    typeof req.params.adjustmentId === "string" ? req.params.adjustmentId : "";
  if (!authenticatedUser?.userId || !uuidPattern.test(adjustmentId)) {
    res.status(400).json({ error: "La corrección seleccionada no es válida." });
    return;
  }

  let client: PoolClient | undefined;
  let transactionStarted = false;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    transactionStarted = true;

    const adjustment = await client.query<{
      id: string;
      route_id: string;
      remito_id: string;
      status: string;
      requested_by: string;
      original_values: CargoValues;
      proposed_values: CargoValues;
    }>(
      `SELECT id, route_id, remito_id, status, requested_by,
              original_values, proposed_values
       FROM dock_remito_adjustments
       WHERE id = $1 AND tenant_id = $2 AND adjustment_mode = 'doble_control'
       FOR UPDATE`,
      [adjustmentId, authenticatedUser.tenantId],
    );
    if (adjustment.rowCount !== 1 || adjustment.rows[0].status !== "pending") {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(404).json({ error: "No se encontró una corrección pendiente." });
      return;
    }
    const pending = adjustment.rows[0];
    if (pending.requested_by === authenticatedUser.userId) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(403).json({
        error: "La corrección debe ser confirmada por una persona distinta a quien la solicitó.",
      });
      return;
    }

    const route = await client.query<{ status: string }>(
      `SELECT status FROM routes
       WHERE id = $1 AND tenant_id = $2
       FOR UPDATE`,
      [pending.route_id, authenticatedUser.tenantId],
    );
    if (route.rowCount !== 1 || route.rows[0].status !== "planificada") {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({
        error: "La hoja de ruta ya no está en preparación; no se puede aprobar la corrección.",
      });
      return;
    }

    const updated = await client.query(
      `UPDATE remitos
       SET weight_kg = $4, packages_count = $5, pallets_count = $6, volume_m3 = $7
       WHERE id = $1 AND tenant_id = $2 AND route_id = $3
         AND COALESCE(weight_kg, 0) = $8
         AND packages_count = $9
         AND pallets_count = $10
         AND COALESCE(volume_m3, 0) = $11`,
      [
        pending.remito_id,
        authenticatedUser.tenantId,
        pending.route_id,
        pending.proposed_values.weight_kg,
        pending.proposed_values.packages_count,
        pending.proposed_values.pallets_count,
        pending.proposed_values.volume_m3,
        pending.original_values.weight_kg,
        pending.original_values.packages_count,
        pending.original_values.pallets_count,
        pending.original_values.volume_m3,
      ],
    );
    if (updated.rowCount !== 1) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      res.status(409).json({
        error: "El remito cambió desde que se solicitó la corrección; volvé a verificar los datos.",
      });
      return;
    }

    await client.query(
      `UPDATE dock_remito_adjustments
       SET status = 'approved', confirmed_by = $3, confirmed_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND tenant_id = $2 AND status = 'pending'`,
      [adjustmentId, authenticatedUser.tenantId, authenticatedUser.userId],
    );
    await client.query("COMMIT");
    transactionStarted = false;
    res.status(200).json({
      success: true,
      status: "approved",
      message: "Corrección confirmada y aplicada al remito.",
    });
  } catch (error) {
    if (transactionStarted && client) await client.query("ROLLBACK");
    next(error);
  } finally {
    client?.release();
  }
};
