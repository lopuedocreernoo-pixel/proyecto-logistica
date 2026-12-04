import assert from "node:assert/strict";
import test from "node:test";
import { isDocumentValidOnDate } from "../src/services/documentValidity";

test("treats a document as valid through its expiration date", () => {
  assert.equal(isDocumentValidOnDate("2026-11-10", "2026-11-10"), true);
  assert.equal(isDocumentValidOnDate("2026-11-09", "2026-11-10"), false);
  assert.equal(isDocumentValidOnDate(new Date("2026-11-10T00:00:00.000Z"), "2026-11-10"), true);
  assert.equal(isDocumentValidOnDate(new Date("2026-11-09T00:00:00.000Z"), "2026-11-10"), false);
  assert.equal(isDocumentValidOnDate(new Date(Number.NaN), "2026-11-10"), false);
  assert.equal(isDocumentValidOnDate(null, "2026-11-10"), false);
});
