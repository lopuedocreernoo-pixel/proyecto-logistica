export function getLocalDateValue(now = new Date()) {
  const date = new Date(now);
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 10);
}

export function getLocalTimeValue(now = new Date()) {
  const date = new Date(now);
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(11, 16);
}

export function formatLocalIsoDate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function getDashboardDateRange(period, currentDate = new Date()) {
  const today = new Date(currentDate);
  const to = formatLocalIsoDate(today);
  if (period === "today") return { from: to, to };

  if (period === "yesterday") {
    today.setDate(today.getDate() - 1);
    const yesterday = formatLocalIsoDate(today);
    return { from: yesterday, to: yesterday };
  }

  if (period === "last7") {
    today.setDate(today.getDate() - 6);
    return { from: formatLocalIsoDate(today), to };
  }

  if (period === "thisMonth") {
    today.setDate(1);
    return { from: formatLocalIsoDate(today), to };
  }

  if (period === "lastMonth") {
    const firstOfThisMonth = new Date(today.getFullYear(), today.getMonth(), 1);
    const lastOfLastMonth = new Date(firstOfThisMonth);
    lastOfLastMonth.setDate(0);
    return {
      from: formatLocalIsoDate(
        new Date(lastOfLastMonth.getFullYear(), lastOfLastMonth.getMonth(), 1),
      ),
      to: formatLocalIsoDate(lastOfLastMonth),
    };
  }

  return null;
}

export function getRecentDateRange(currentDate = new Date(), days = 30) {
  const to = formatLocalIsoDate(currentDate);
  const from = new Date(currentDate);
  from.setDate(from.getDate() - Math.max(0, Math.trunc(days) - 1));
  return { from: formatLocalIsoDate(from), to };
}

export function getVehicleTypeKey(vehicle) {
  return vehicle.vehicle_type?.trim().toLocaleLowerCase("es-AR") || "__unspecified__";
}

export function hasValidVehicleTypeCapacities(capacities) {
  const weight = Number(capacities.max_weight_kg);
  const volume = Number(capacities.max_volume_m3);
  const rawPallets = String(capacities.max_pallets ?? "").trim();
  const pallets = rawPallets === "" ? 0 : Number(rawPallets);
  return Number.isFinite(weight) &&
    weight >= 0 &&
    weight <= 1_000_000 &&
    Number.isFinite(volume) &&
    volume >= 0 &&
    volume <= 1_000_000 &&
    (rawPallets === "" || /^\d+$/.test(rawPallets)) &&
    pallets >= 0 &&
    pallets <= 1_000_000 &&
    (weight > 0 || volume > 0 || pallets > 0);
}

export function formatReportDate(date) {
  const [year, month, day] = date.split("-");
  return `${day}/${month}/${year}`;
}

export function formatWeight(value) {
  return new Intl.NumberFormat("es-AR", {
    maximumFractionDigits: 2,
  }).format(value);
}

export function formatArgentineDate(value) {
  const date = String(value ?? "").slice(0, 10);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : "—";
}

export function formatArgentineDateTime(value) {
  if (value === null || value === undefined || value === "") return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const pad = (part) => String(part).padStart(2, "0");
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function formatReportDateFilename(value) {
  return formatArgentineDate(value).replace(/\//g, "-");
}

export function formatReceivingWindows(stop) {
  const windows = [
    [stop.receiving_start, stop.receiving_end],
    [stop.receiving_start_2, stop.receiving_end_2],
  ]
    .filter(([start, end]) => start && end)
    .map(([start, end]) => `${String(start).slice(0, 5)}–${String(end).slice(0, 5)}`);
  return windows.length > 0 ? windows.join(" / ") : "sin horario";
}

export function parseArgentineDate(value) {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(value).trim());
  if (!match) return null;
  const [, day, month, year] = match;
  const isoDate = `${year}-${month}-${day}`;
  const parsed = new Date(`${isoDate}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === isoDate
    ? isoDate
    : null;
}
