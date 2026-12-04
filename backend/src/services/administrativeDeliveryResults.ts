import { deliveryReasons } from "./deliveryReasons";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const deliveryStatuses = new Set([
  "entregado_conforme",
  "entrega_parcial",
  "rechazado_total",
]);

export interface AdministrativeDeliveryResult {
  remito_id: string;
  status: string;
  reason_code?: string;
  custom_reason?: string;
}

export function parseAdministrativeDeliveryResults(
  value: unknown,
): AdministrativeDeliveryResult[] | null {
  if (typeof value !== "string") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;

  const results: AdministrativeDeliveryResult[] = [];
  for (const candidate of parsed) {
    if (candidate === null || typeof candidate !== "object" || Array.isArray(candidate)) {
      return null;
    }

    const result = candidate as Record<string, unknown>;
    const { remito_id: remitoId, status } = result;
    const rawReasonCode = result.reason_code;
    const rawCustomReason = result.custom_reason;
    if (
      typeof remitoId !== "string" ||
      !uuidPattern.test(remitoId) ||
      typeof status !== "string" ||
      !deliveryStatuses.has(status) ||
      (rawReasonCode !== undefined && typeof rawReasonCode !== "string") ||
      (rawCustomReason !== undefined && typeof rawCustomReason !== "string")
    ) {
      return null;
    }

    const reasonCode = typeof rawReasonCode === "string" && rawReasonCode.length > 0
      ? rawReasonCode
      : undefined;
    const customReason = typeof rawCustomReason === "string" && rawCustomReason.trim().length > 0
      ? rawCustomReason.trim()
      : undefined;

    if (
      (customReason?.length ?? 0) > 2000 ||
      (status === "entregado_conforme"
        ? reasonCode !== undefined || customReason !== undefined
        : !reasonCode ||
          !deliveryReasons[status]?.includes(reasonCode) ||
          (reasonCode === "Otro motivo"
            ? customReason === undefined
            : customReason !== undefined))
    ) {
      return null;
    }

    results.push({
      remito_id: remitoId,
      status,
      ...(reasonCode ? { reason_code: reasonCode } : {}),
      ...(customReason ? { custom_reason: customReason } : {}),
    });
  }
  return results;
}
