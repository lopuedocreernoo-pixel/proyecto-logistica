import assert from "node:assert/strict";
import test from "node:test";
import { parseAdministrativeDeliveryResults } from "../src/services/administrativeDeliveryResults";

const remitoId = "41000000-0000-4000-8000-000000000061";

function parseResult(result: Record<string, unknown>) {
  return parseAdministrativeDeliveryResults(JSON.stringify([{
    remito_id: remitoId,
    ...result,
  }]));
}

test("accepts delivered results carrying empty optional fields from older clients", () => {
  assert.deepEqual(
    parseResult({
      status: "entregado_conforme",
      reason_code: "",
      custom_reason: "",
    }),
    [{ remito_id: remitoId, status: "entregado_conforme" }],
  );
});

test("accepts typed reasons without empty custom-reason values", () => {
  assert.deepEqual(
    parseResult({
      status: "rechazado_total",
      reason_code: "Cliente cerrado",
      custom_reason: "",
    }),
    [{
      remito_id: remitoId,
      status: "rechazado_total",
      reason_code: "Cliente cerrado",
    }],
  );
});

test("requires a description for the other reason and rejects unrelated fields", () => {
  assert.equal(
    parseResult({ status: "entrega_parcial", reason_code: "Otro motivo" }),
    null,
  );
  assert.equal(
    parseResult({
      status: "entrega_parcial",
      reason_code: "Otro motivo",
      custom_reason: "   ",
    }),
    null,
  );
  assert.equal(
    parseResult({
      status: "entrega_parcial",
      reason_code: "Faltante de mercadería",
      custom_reason: "Texto incompatible",
    }),
    null,
  );
});
