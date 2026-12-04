import assert from "node:assert/strict";
import test from "node:test";
import {
  formatArgentineDate,
  formatArgentineDateTime,
  formatLocalIsoDate,
  formatReportDateFilename,
  formatReceivingWindows,
  getDashboardDateRange,
  getRecentDateRange,
  getVehicleTypeKey,
  hasValidVehicleTypeCapacities,
  parseArgentineDate,
} from "./dashboardUtils.js";

test("formats and validates Argentine calendar dates", () => {
  assert.equal(formatArgentineDate("2024-02-29"), "29/02/2024");
  assert.equal(parseArgentineDate("29/02/2024"), "2024-02-29");
  assert.equal(parseArgentineDate("29/02/2023"), null);
  assert.equal(parseArgentineDate("31/04/2024"), null);
  assert.equal(parseArgentineDate("2024-02-29"), null);
});

test("formats date-times and report filenames with four-digit Argentine dates", () => {
  assert.equal(formatArgentineDateTime(new Date(2026, 10, 11, 9, 5)), "11/11/2026 09:05");
  assert.equal(formatReportDateFilename("2026-11-11"), "11-11-2026");
});

test("builds date ranges across month and year boundaries", () => {
  const today = new Date(2026, 0, 2, 12);
  assert.deepEqual(getDashboardDateRange("last7", today), {
    from: "2025-12-27",
    to: "2026-01-02",
  });
  assert.deepEqual(getDashboardDateRange("lastMonth", today), {
    from: "2025-12-01",
    to: "2025-12-31",
  });
  assert.equal(getDashboardDateRange("custom", today), null);
  assert.equal(formatLocalIsoDate(new Date(2026, 0, 2)), "2026-01-02");
});

test("builds a recent operational range including today", () => {
  assert.deepEqual(getRecentDateRange(new Date(2026, 10, 11, 12)), {
    from: "2026-10-13",
    to: "2026-11-11",
  });
  assert.deepEqual(getRecentDateRange(new Date(2026, 0, 2, 12), 7), {
    from: "2025-12-27",
    to: "2026-01-02",
  });
});

test("normalizes vehicle types and validates configured capacity measures", () => {
  assert.equal(getVehicleTypeKey({ vehicle_type: " Camión " }), "camión");
  assert.equal(getVehicleTypeKey({ vehicle_type: null }), "__unspecified__");
  assert.equal(
    hasValidVehicleTypeCapacities({
      max_weight_kg: "1000",
      max_volume_m3: "10",
      max_pallets: "4",
    }),
    true,
  );
  assert.equal(
    hasValidVehicleTypeCapacities({
      max_weight_kg: "1000",
      max_volume_m3: "10",
      max_pallets: "4.5",
    }),
    false,
  );
  assert.equal(
    hasValidVehicleTypeCapacities({
      max_weight_kg: "1500",
      max_volume_m3: "0",
      max_pallets: "",
    }),
    true,
  );
  assert.equal(
    hasValidVehicleTypeCapacities({
      max_weight_kg: "0",
      max_volume_m3: "",
      max_pallets: "8",
    }),
    true,
  );
  assert.equal(
    hasValidVehicleTypeCapacities({
      max_weight_kg: "0",
      max_volume_m3: "0",
      max_pallets: "0",
    }),
    false,
  );
});

test("formats split receiving windows", () => {
  assert.equal(
    formatReceivingWindows({
      receiving_start: "08:00:00",
      receiving_end: "12:00:00",
      receiving_start_2: "13:00",
      receiving_end_2: "17:00",
    }),
    "08:00–12:00 / 13:00–17:00",
  );
  assert.equal(formatReceivingWindows({}), "sin horario");
});
