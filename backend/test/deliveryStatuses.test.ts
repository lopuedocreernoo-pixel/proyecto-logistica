import assert from "node:assert/strict";
import test from "node:test";
import { deliveryStatusToRemitoStatus } from "../src/services/deliveryStatuses";

test("keeps successful and partial deliveries assigned as final outcomes", () => {
  assert.equal(deliveryStatusToRemitoStatus.entregado_conforme, "entregado");
  assert.equal(deliveryStatusToRemitoStatus.entrega_parcial, "parcial");
});

test("returns a rejected delivery to pending for future assignment", () => {
  assert.equal(deliveryStatusToRemitoStatus.rechazado_total, "pendiente");
});
