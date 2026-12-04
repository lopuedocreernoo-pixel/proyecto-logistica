import assert from "node:assert/strict";
import test from "node:test";
import { canCompleteSecondDispatchControl } from "../src/services/dispatchAuditRules";

test("requires a different operator to complete a double control", () => {
  assert.equal(
    canCompleteSecondDispatchControl("operator-one", "operator-one"),
    false,
  );
  assert.equal(
    canCompleteSecondDispatchControl("operator-one", "operator-two"),
    true,
  );
  assert.equal(canCompleteSecondDispatchControl(null, "operator-two"), false);
});
