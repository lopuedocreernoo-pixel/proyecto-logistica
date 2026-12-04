import type { PoolClient } from "pg";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;

export interface OperationalControlDefinition {
  id: string;
  control_key: string;
  label: string;
  value_type: "boolean" | "text" | "date";
  is_required: boolean;
}

export interface OperationalControlAnswer {
  definition: OperationalControlDefinition;
  value: string;
}

export async function persistDispatchControlAnswers(
  client: PoolClient,
  auditId: string,
  answers: OperationalControlAnswer[],
  stage: "first" | "second",
): Promise<void> {
  for (const answer of answers) {
    const status =
      answer.definition.value_type === "boolean"
        ? answer.value === "true"
          ? "conforme"
          : "no_conforme"
        : "registrado";
    if (stage === "first") {
      await client.query(
        `INSERT INTO dispatch_audit_items
          (dispatch_audit_id, control_definition_id, item_key, item_description,
           first_control_status, first_control_value, is_mandatory)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          auditId,
          answer.definition.id,
          answer.definition.control_key,
          answer.definition.label,
          status,
          answer.value,
          answer.definition.is_required,
        ],
      );
    } else {
      const updated = await client.query(
        `UPDATE dispatch_audit_items
         SET second_control_status = $1, second_control_value = $2
         WHERE dispatch_audit_id = $3 AND control_definition_id = $4`,
        [status, answer.value, auditId, answer.definition.id],
      );
      if (updated.rowCount !== 1) {
        throw new Error("No se encontró el primer registro del control de carga.");
      }
    }
  }
}

export async function validateOperationalControlAnswers(
  client: PoolClient,
  tenantId: string,
  category: "vehicle" | "cargo" | "dock",
  rawAnswers: unknown,
): Promise<{ answers: OperationalControlAnswer[]; error?: string }> {
  const definitions = await client.query<OperationalControlDefinition>(
    `SELECT id, control_key, label, value_type, is_required
     FROM tenant_control_definitions
     WHERE tenant_id = $1 AND category = $2 AND is_active = TRUE
     ORDER BY sort_order, label`,
    [tenantId, category],
  );
  const answersInput = rawAnswers ?? [];
  if (!Array.isArray(answersInput)) {
    return { answers: [], error: "Las respuestas de controles deben enviarse como una lista." };
  }

  const values = new Map<string, string>();
  for (const rawAnswer of answersInput) {
    if (
      typeof rawAnswer !== "object" ||
      rawAnswer === null ||
      !("control_definition_id" in rawAnswer) ||
      !("value" in rawAnswer) ||
      typeof rawAnswer.control_definition_id !== "string" ||
      !uuidPattern.test(rawAnswer.control_definition_id) ||
      typeof rawAnswer.value !== "string" ||
      values.has(rawAnswer.control_definition_id)
    ) {
      return { answers: [], error: "Una respuesta de control tiene un formato inválido o está duplicada." };
    }
    values.set(rawAnswer.control_definition_id, rawAnswer.value.trim());
  }

  const knownIds = new Set(definitions.rows.map((definition) => definition.id));
  if ([...values.keys()].some((id) => !knownIds.has(id))) {
    return { answers: [], error: "Se enviaron controles inexistentes o inactivos para esta empresa." };
  }

  const answers: OperationalControlAnswer[] = [];
  for (const definition of definitions.rows) {
    const value = values.get(definition.id);
    if (value === undefined || value === "") {
      if (definition.is_required) {
        return {
          answers: [],
          error: `El control "${definition.label}" es obligatorio.`,
        };
      }
      continue;
    }
    if (
      (definition.value_type === "boolean" && value !== "true" && value !== "false") ||
      (definition.value_type === "date" &&
        (!datePattern.test(value) ||
          Number.isNaN(Date.parse(`${value}T00:00:00.000Z`)) ||
          new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) !== value)) ||
      (definition.value_type === "text" && value.length > 2000)
    ) {
      return {
        answers: [],
        error: `La respuesta del control "${definition.label}" no coincide con su tipo.`,
      };
    }
    answers.push({ definition, value });
  }
  return { answers };
}
