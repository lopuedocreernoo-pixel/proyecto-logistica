import type { RequestHandler } from "express";
import pool from "../config/db";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const allowedCategories = new Set(["vehicle", "cargo", "dock"]);
const allowedValueTypes = new Set(["boolean", "text", "date"]);

function createControlKey(label: string): string {
  const normalized = label
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 100);
  return normalized || "control";
}

export const getControlDefinitions: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const category = req.query.category;
  if (!authenticatedUser || (category !== undefined && !allowedCategories.has(String(category)))) {
    res.status(authenticatedUser ? 400 : 401).json({ error: "Categoría de controles no válida." });
    return;
  }
  try {
    const result = await pool.query(
      `SELECT id, category, control_key, label, value_type,
              is_required, is_active, sort_order
       FROM tenant_control_definitions
       WHERE tenant_id = $1 AND ($2::text IS NULL OR category = $2)
       ORDER BY category, sort_order, label`,
      [authenticatedUser.tenantId, category ?? null],
    );
    res.status(200).json({ controls: result.rows });
  } catch (error) {
    next(error);
  }
};

export const createControlDefinition: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const { category, label: rawLabel, value_type: valueType, is_required: isRequired = true } =
    req.body ?? {};
  const label = typeof rawLabel === "string" ? rawLabel.trim() : "";
  if (
    !authenticatedUser ||
    typeof category !== "string" ||
    !allowedCategories.has(category) ||
    label.length === 0 ||
    label.length > 255 ||
    typeof valueType !== "string" ||
    !allowedValueTypes.has(valueType) ||
    typeof isRequired !== "boolean"
  ) {
    res.status(400).json({ error: "Definición de control inválida." });
    return;
  }

  try {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO tenant_control_definitions
        (tenant_id, category, control_key, label, value_type, is_required, sort_order)
       SELECT $1, $2::varchar, $3, $4, $5, $6,
              COALESCE(MAX(sort_order), 0) + 1
       FROM tenant_control_definitions
       WHERE tenant_id = $1 AND category = $2
       RETURNING id`,
      [
        authenticatedUser.tenantId,
        category,
        createControlKey(label),
        label,
        valueType,
        isRequired,
      ],
    );
    res.status(201).json({ message: "Control creado.", control_id: result.rows[0].id });
  } catch (error) {
    next(error);
  }
};

export const updateControlDefinition: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const controlId = req.params.controlId;
  const { label: rawLabel, is_required: isRequired, is_active: isActive } = req.body ?? {};
  const label = typeof rawLabel === "string" ? rawLabel.trim() : undefined;
  if (
    !authenticatedUser ||
    typeof controlId !== "string" ||
    !uuidPattern.test(controlId) ||
    (label !== undefined && (label.length === 0 || label.length > 255)) ||
    (isRequired !== undefined && typeof isRequired !== "boolean") ||
    (isActive !== undefined && typeof isActive !== "boolean") ||
    (label === undefined && isRequired === undefined && isActive === undefined)
  ) {
    res.status(400).json({ error: "Actualización de control inválida." });
    return;
  }
  try {
    const result = await pool.query(
      `UPDATE tenant_control_definitions
       SET label = COALESCE($1, label),
           is_required = COALESCE($2, is_required),
           is_active = COALESCE($3, is_active)
       WHERE id = $4 AND tenant_id = $5
       RETURNING id`,
      [label ?? null, isRequired ?? null, isActive ?? null, controlId, authenticatedUser.tenantId],
    );
    if (result.rowCount !== 1) {
      res.status(404).json({ error: "Control no encontrado." });
      return;
    }
    res.status(200).json({ message: "Control actualizado." });
  } catch (error) {
    next(error);
  }
};
