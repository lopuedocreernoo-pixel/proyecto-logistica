import type { RequestHandler } from "express";
import type { Response } from "express";
import {
  Document,
  PageOrientation,
  Packer,
  Paragraph,
  TextRun,
} from "docx";
import ExcelJS from "exceljs";
import pool from "../config/db";

const maximumReportRows = 50_000;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const displayDatePattern = /^\d{2}([/-])\d{2}\1\d{4}$/;

interface DeliveryReportRow {
  fecha_entrega: string;
  codigo_hoja_ruta: string;
  cliente: string;
  empresa_transporte: string | null;
  total_remitos: number;
  total_bultos: number;
  peso_total_kg: string;
  volumen_total_m3: string;
  estado_entrega: string;
}

type ReportValue = string | number | boolean | null;
type ReportRow = Record<string, ReportValue>;

const excelContentType =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

function isValidDate(value: unknown): value is string {
  if (typeof value !== "string" || !datePattern.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function parseDisplayDate(value: unknown): string | undefined {
  if (typeof value !== "string" || !displayDatePattern.test(value)) {
    return undefined;
  }

  const [day, month, year] = value.split(/[/-]/);
  const isoDate = `${year}-${month}-${day}`;
  return isValidDate(isoDate) ? isoDate : undefined;
}

function formatDisplayDate(isoDate: string): string {
  const [year, month, day] = isoDate.split("-");
  return `${day}-${month}-${year}`;
}

function getDateRange(req: Parameters<RequestHandler>[0], res: Response) {
  const from = req.query.from ?? req.query.start_date;
  const to = req.query.to ?? req.query.end_date;
  const fromIso = parseDisplayDate(from);
  const toIso = parseDisplayDate(to);
  if (!fromIso || !toIso || fromIso > toIso) {
    res.status(400).json({
      error: "Se requieren fechas válidas en formato DD/MM/YYYY; from debe ser anterior o igual a to.",
    });
    return undefined;
  }
  return {
    from: formatDisplayDate(fromIso),
    to: formatDisplayDate(toIso),
    fromIso,
    toIso,
  };
}

async function sendExcelReport(
  res: Response,
  worksheetName: string,
  filenamePrefix: string,
  from: string,
  to: string,
  columns: Array<{ header: string; key: string; width: number; wrapText?: boolean }>,
  rows: ReportRow[],
  additionalSheets: Array<{
    name: string;
    columns: Array<{ header: string; key: string; width: number; wrapText?: boolean }>;
    rows: ReportRow[];
  }> = [],
): Promise<void> {
  if (rows.length > maximumReportRows) {
    res.status(413).json({
      error: `El reporte supera el límite de ${maximumReportRows} filas. Reducí el rango de fechas.`,
    });
    return;
  }

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "TMS Local";
  workbook.created = new Date();
  const worksheet = workbook.addWorksheet(worksheetName);
  worksheet.columns = columns.map(({ wrapText, ...column }) => ({
    ...column,
    style: wrapText ? { alignment: { wrapText: true, vertical: "top" } } : undefined,
  }));
  worksheet.addRows(rows);
  worksheet.getRow(1).font = { bold: true };
  worksheet.autoFilter = {
    from: "A1",
    to: `${String.fromCharCode(64 + columns.length)}${Math.max(1, rows.length + 1)}`,
  };
  worksheet.views = [{ state: "frozen", ySplit: 1 }];
  for (const sheet of additionalSheets) {
    if (sheet.rows.length > maximumReportRows) {
      res.status(413).json({
        error: `El reporte supera el límite de ${maximumReportRows} filas en la hoja ${sheet.name}. Reducí el rango de fechas.`,
      });
      return;
    }
    const additionalWorksheet = workbook.addWorksheet(sheet.name);
    additionalWorksheet.columns = sheet.columns.map(({ wrapText, ...column }) => ({
      ...column,
      style: wrapText ? { alignment: { wrapText: true, vertical: "top" } } : undefined,
    }));
    additionalWorksheet.addRows(sheet.rows);
    additionalWorksheet.getRow(1).font = { bold: true };
    additionalWorksheet.autoFilter = {
      from: "A1",
      to: `${String.fromCharCode(64 + sheet.columns.length)}${Math.max(1, sheet.rows.length + 1)}`,
    };
    additionalWorksheet.views = [{ state: "frozen", ySplit: 1 }];
  }

  const file = await workbook.xlsx.writeBuffer();
  const filename = `${filenamePrefix}-${from}-${to}.xlsx`;
  res
    .status(200)
    .setHeader("Content-Type", excelContentType)
    .setHeader("Content-Disposition", `attachment; filename="${filename}"`)
    .send(Buffer.from(file));
}

const operationsReportQuery = `
  WITH route_scope AS (
    SELECT route.id AS route_id,
           route.tenant_id,
           route.vehicle_id,
           route.scheduled_date,
           route.route_code,
           to_char(route.scheduled_date, 'DD/MM/YYYY') AS scheduled_date_label,
           COALESCE(vehicle.plate, '') AS plate,
           COALESCE(carrier.name, route.carrier_company, vehicle.carrier_company, '') AS carrier_company
    FROM routes route
    LEFT JOIN vehicles vehicle
      ON vehicle.id = route.vehicle_id AND vehicle.tenant_id = route.tenant_id
    LEFT JOIN carrier_companies carrier
      ON carrier.id = route.carrier_id AND carrier.tenant_id = route.tenant_id
    WHERE route.tenant_id = $1
      AND route.scheduled_date BETWEEN $2::date AND $3::date
  ),
  inspection_scope AS (
    SELECT scope.*, inspection.id AS inspection_id, inspection.control_date,
           inspection.status AS inspection_status,
           inspection.vtv_expiration_date, inspection.insurance_expiration_date,
           inspection.license_expiration_date,
           inspection.is_vtv_valid, inspection.is_insurance_valid,
           inspection.is_license_valid, inspector.full_name AS inspector_name
    FROM route_scope scope
    JOIN vehicle_inspections inspection
      ON inspection.tenant_id = scope.tenant_id
     AND inspection.vehicle_id = scope.vehicle_id
     AND inspection.control_date >= $2::date
     AND inspection.control_date < ($3::date + 1)
     AND (
       inspection.route_id = scope.route_id
       OR (
         inspection.route_id IS NULL
         AND inspection.control_date::date = scope.scheduled_date
         AND (
           SELECT COUNT(*)
           FROM routes legacy_route
           WHERE legacy_route.tenant_id = inspection.tenant_id
             AND legacy_route.vehicle_id = inspection.vehicle_id
             AND legacy_route.scheduled_date = inspection.control_date::date
         ) = 1
       )
     )
    LEFT JOIN users inspector
      ON inspector.id = inspection.inspector_user_id
     AND inspector.tenant_id = inspection.tenant_id
  ),
  audit_scope AS (
    SELECT scope.*, audit.id AS audit_id, audit.audit_mode, audit.status AS audit_status,
           audit.first_control_completed_at, audit.first_control_user_id,
           first_user.full_name AS first_control_user_name,
           audit.second_control_completed_at, audit.second_control_user_id,
           second_user.full_name AS second_control_user_name,
           audit.observations
    FROM route_scope scope
    JOIN dispatch_audits audit
      ON audit.route_id = scope.route_id AND audit.tenant_id = scope.tenant_id
    LEFT JOIN users first_user
      ON first_user.id = audit.first_control_user_id
     AND first_user.tenant_id = audit.tenant_id
    LEFT JOIN users second_user
      ON second_user.id = audit.second_control_user_id
     AND second_user.tenant_id = audit.tenant_id
  ),
  checks AS (
    SELECT inspection.route_code, inspection.scheduled_date_label, inspection.plate,
           inspection.carrier_company, 'Unidad'::text AS control_area,
           legal.control_name, legal.control_result AS unit_result,
           inspection.inspector_name AS unit_operator,
           to_char(inspection.control_date, 'DD/MM/YYYY HH24:MI:SS') AS unit_timestamp,
           NULL::text AS first_dispatch_result, NULL::text AS first_dispatch_operator,
           NULL::text AS first_dispatch_timestamp, NULL::text AS second_dispatch_result,
           NULL::text AS second_dispatch_operator, NULL::text AS second_dispatch_timestamp,
           NULL::text AS audit_mode, inspection.inspection_status AS audit_status,
           NULL::text AS dispatch_detail, inspection.route_id, inspection.scheduled_date,
           inspection.control_date AS sort_timestamp, 1 AS sort_group,
           legal.control_value_type
    FROM inspection_scope inspection
    CROSS JOIN LATERAL (
      VALUES
        (
          'VTV',
          COALESCE(
            to_char(inspection.vtv_expiration_date, 'YYYY-MM-DD'),
            CASE WHEN inspection.is_vtv_valid THEN 'Conforme' ELSE 'No conforme' END
          ),
          CASE WHEN inspection.vtv_expiration_date IS NOT NULL THEN 'date'::text END
        ),
        (
          'Seguro',
          COALESCE(
            to_char(inspection.insurance_expiration_date, 'YYYY-MM-DD'),
            CASE WHEN inspection.is_insurance_valid THEN 'Conforme' ELSE 'No conforme' END
          ),
          CASE WHEN inspection.insurance_expiration_date IS NOT NULL THEN 'date'::text END
        ),
        (
          'Licencia de conducir',
          COALESCE(
            to_char(inspection.license_expiration_date, 'YYYY-MM-DD'),
            CASE WHEN inspection.is_license_valid THEN 'Conforme' ELSE 'No conforme' END
          ),
          CASE WHEN inspection.license_expiration_date IS NOT NULL THEN 'date'::text END
        )
    ) AS legal(control_name, control_result, control_value_type)

    UNION ALL

    SELECT inspection.route_code, inspection.scheduled_date_label, inspection.plate,
           inspection.carrier_company,
           CASE definition.category
             WHEN 'vehicle' THEN 'Unidad'
             ELSE 'Unidad'
           END AS control_area,
           definition.label AS control_name,
           CASE
             WHEN definition.value_type = 'date' THEN item.value
             WHEN item.is_compliant IS TRUE THEN 'Conforme: ' || item.value
             WHEN item.is_compliant IS FALSE THEN 'No conforme: ' || item.value
             ELSE item.value
           END AS unit_result,
           inspection.inspector_name AS unit_operator,
           to_char(item.created_at, 'DD/MM/YYYY HH24:MI:SS') AS unit_timestamp,
           NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text,
           NULL::text, inspection.inspection_status, NULL::text, inspection.route_id,
           inspection.scheduled_date, item.created_at AS sort_timestamp, 2 AS sort_group,
           definition.value_type::text AS control_value_type
    FROM inspection_scope inspection
    JOIN vehicle_inspection_items item ON item.inspection_id = inspection.inspection_id
    JOIN tenant_control_definitions definition
      ON definition.id = item.control_definition_id
     AND definition.tenant_id = inspection.tenant_id

    UNION ALL

    SELECT audit.route_code, audit.scheduled_date_label, audit.plate,
           audit.carrier_company, 'Despacho'::text, 'Resumen de auditoría'::text,
           NULL::text, NULL::text, NULL::text,
           CASE
             WHEN audit.first_control_completed_at IS NULL THEN 'No ejecutado'
             ELSE 'Realizado'
           END,
           audit.first_control_user_name,
           to_char(audit.first_control_completed_at, 'DD/MM/YYYY HH24:MI:SS'),
           CASE
             WHEN audit.second_control_completed_at IS NULL THEN 'No ejecutado'
             ELSE 'Realizado'
           END,
           audit.second_control_user_name,
           to_char(audit.second_control_completed_at, 'DD/MM/YYYY HH24:MI:SS'),
           audit.audit_mode, audit.audit_status, audit.observations, audit.route_id,
           audit.scheduled_date, audit.first_control_completed_at, 3 AS sort_group,
           NULL::text AS control_value_type
    FROM audit_scope audit

    UNION ALL

    SELECT audit.route_code, audit.scheduled_date_label, audit.plate,
           audit.carrier_company,
           CASE definition.category
             WHEN 'dock' THEN 'Andén'
             WHEN 'cargo' THEN 'Carga'
             ELSE 'Despacho'
           END AS control_area,
           definition.label AS control_name,
           NULL::text, NULL::text, NULL::text,
           CASE
             WHEN definition.value_type = 'date' THEN item.first_control_value
             WHEN item.first_control_status IS NULL THEN 'No ejecutado'
             ELSE concat_ws(': ', item.first_control_status, item.first_control_value)
           END,
           audit.first_control_user_name,
           to_char(audit.first_control_completed_at, 'DD/MM/YYYY HH24:MI:SS'),
           CASE
             WHEN definition.value_type = 'date' THEN item.second_control_value
             WHEN item.second_control_status IS NULL THEN 'No ejecutado'
             ELSE concat_ws(': ', item.second_control_status, item.second_control_value)
           END,
           audit.second_control_user_name,
           to_char(audit.second_control_completed_at, 'DD/MM/YYYY HH24:MI:SS'),
           audit.audit_mode, audit.audit_status, audit.observations, audit.route_id,
           audit.scheduled_date, audit.first_control_completed_at, 4 AS sort_group,
           definition.value_type::text AS control_value_type
    FROM audit_scope audit
    JOIN dispatch_audit_items item ON item.dispatch_audit_id = audit.audit_id
    LEFT JOIN tenant_control_definitions definition
      ON definition.id = item.control_definition_id
     AND definition.tenant_id = audit.tenant_id

    UNION ALL

    SELECT audit.route_code, audit.scheduled_date_label, audit.plate,
           audit.carrier_company, 'Carga'::text, 'Verificación de remitos y estado general'::text,
           NULL::text, NULL::text, NULL::text,
           CASE WHEN first_verification.id IS NULL THEN 'No ejecutado' ELSE
             'Conforme: ' || jsonb_array_length(first_verification.remito_snapshot)::text ||
             ' remito(s) verificado(s) - ' ||
             COALESCE((
               SELECT string_agg(
                 (snapshot.value->>'remito_number') || ' (' ||
                   (snapshot.value->>'weight_kg') || ' kg',
                 ', '
               )
               FROM jsonb_array_elements(first_verification.remito_snapshot) AS snapshot(value)
             ), '')
           END,
           first_user.full_name,
           to_char(first_verification.created_at, 'DD/MM/YYYY HH24:MI:SS'),
           CASE WHEN second_verification.id IS NULL THEN 'No ejecutado' ELSE
             'Conforme: ' || jsonb_array_length(second_verification.remito_snapshot)::text ||
             ' remito(s) verificado(s) - ' ||
             COALESCE((
               SELECT string_agg(
                 (snapshot.value->>'remito_number') || ' (' ||
                   (snapshot.value->>'weight_kg') || ' kg',
                 ', '
               )
               FROM jsonb_array_elements(second_verification.remito_snapshot) AS snapshot(value)
             ), '')
           END,
           second_user.full_name,
           to_char(second_verification.created_at, 'DD/MM/YYYY HH24:MI:SS'),
           audit.audit_mode, audit.audit_status, audit.observations, audit.route_id,
           audit.scheduled_date, audit.first_control_completed_at, 5 AS sort_group,
           NULL::text AS control_value_type
    FROM audit_scope audit
    LEFT JOIN dispatch_audit_cargo_verifications first_verification
      ON first_verification.dispatch_audit_id = audit.audit_id
     AND first_verification.stage = 'first'
    LEFT JOIN users first_user
      ON first_user.id = first_verification.operator_user_id
     AND first_user.tenant_id = audit.tenant_id
    LEFT JOIN dispatch_audit_cargo_verifications second_verification
      ON second_verification.dispatch_audit_id = audit.audit_id
     AND second_verification.stage = 'second'
    LEFT JOIN users second_user
      ON second_user.id = second_verification.operator_user_id
     AND second_user.tenant_id = audit.tenant_id
  )
  SELECT route_id, route_code, scheduled_date_label AS fecha_programada, plate AS patente,
         carrier_company AS empresa_transporte, control_area AS tipo_control,
         control_name AS control, unit_result AS resultado_unidad,
         control_value_type,
         unit_operator AS responsable_unidad, unit_timestamp AS fecha_hora_unidad,
         first_dispatch_result AS resultado_primer_control,
         first_dispatch_operator AS responsable_primer_control,
         first_dispatch_timestamp AS fecha_hora_primer_control,
         second_dispatch_result AS resultado_segundo_control,
         second_dispatch_operator AS responsable_segundo_control,
         second_dispatch_timestamp AS fecha_hora_segundo_control,
         audit_mode AS modalidad_auditoria, audit_status AS estado_auditoria,
         dispatch_detail AS observaciones
  FROM checks
  ORDER BY scheduled_date, route_code, sort_timestamp NULLS LAST, sort_group, control_name
`;

async function queryOperationsExportReport(
  tenantId: string,
  fromIso: string,
  toIso: string,
  limit: number,
) {
  return pool.query<ReportRow>(
    `SELECT route_id,
    route_code,
            MIN(fecha_programada) AS fecha_programada,
            string_agg(DISTINCT NULLIF(patente, ''), E'\n' ORDER BY NULLIF(patente, ''))
              AS patente,
            string_agg(
              DISTINCT NULLIF(empresa_transporte, ''),
              E'\n' ORDER BY NULLIF(empresa_transporte, '')
            ) AS empresa_transporte,
            string_agg(DISTINCT modalidad_auditoria, E'\n' ORDER BY modalidad_auditoria)
              AS modalidad_auditoria,
            string_agg(
              DISTINCT estado_auditoria,
              E'\n' ORDER BY estado_auditoria
            ) AS estado_auditoria_anden,
            string_agg(DISTINCT observaciones, E'\n' ORDER BY observaciones) AS observaciones
     FROM (${operationsReportQuery}) operation_checks
     GROUP BY route_id, route_code
     ORDER BY to_date(MIN(fecha_programada), 'DD/MM/YYYY'), route_code
     LIMIT $4`,
    [tenantId, fromIso, toIso, limit],
  );
}

async function queryOperationsControlDetails(
  tenantId: string,
  fromIso: string,
  toIso: string,
  routeIds: string[],
) {
  return pool.query<ReportRow>(
    `SELECT *
     FROM (${operationsReportQuery}) operation_checks
     WHERE route_id = ANY($4::uuid[])
     ORDER BY route_id, tipo_control, control`,
    [tenantId, fromIso, toIso, routeIds],
  );
}

function getOperationsControlColumns(controlRows: ReportRow[]) {
  const areasByControlName = new Map<string, Set<string>>();
  for (const row of controlRows) {
    if (typeof row.control !== "string" || !row.control) continue;
    const area = typeof row.tipo_control === "string" ? row.tipo_control : "Control";
    const areas = areasByControlName.get(row.control) ?? new Set<string>();
    areas.add(area);
    areasByControlName.set(row.control, areas);
  }

  const columns = new Map<string, string>();
  for (const row of controlRows) {
    if (typeof row.control !== "string" || !row.control) continue;
    const area = typeof row.tipo_control === "string" ? row.tipo_control : "Control";
    const key = `${area}\u0000${row.control}`;
    if (!columns.has(key)) {
      const areas = areasByControlName.get(row.control);
      const header = areas && areas.size > 1 ? `${row.control} (${area})` : row.control;
      columns.set(key, header);
    }
  }
  return new Map(
    [...columns].sort((left, right) =>
      left[1].localeCompare(right[1], "es", { sensitivity: "base" }),
    ),
  );
}

function addControlResult(
  controlValues: Map<string, string[]>,
  key: string,
  result: unknown,
  timestamp: unknown,
  valueType: unknown,
  stage?: string,
) {
  if (typeof result !== "string" || !result || result === "No ejecutado") return;
  if (valueType === "date") {
    const isoDate = /^(\d{4})-(\d{2})-(\d{2})/.exec(result);
    const dateResult = isoDate
      ? `${isoDate[3]}/${isoDate[2]}/${isoDate[1]}`
      : result;
    const values = controlValues.get(key) ?? [];
    if (!values.includes(dateResult)) values.push(dateResult);
    controlValues.set(key, values);
    return;
  }
  const identity = [stage, result].filter(Boolean).join(" · ");
  const value = [
    identity,
    typeof timestamp === "string" && timestamp ? `Fecha: ${timestamp}` : undefined,
  ].filter(Boolean).join(" · ");
  const values = controlValues.get(key) ?? [];
  const existingIndex = values.findIndex(
    (existing) => existing === identity || existing.startsWith(`${identity} · Fecha:`),
  );
  if (existingIndex < 0) {
    values.push(value);
  } else if (typeof timestamp === "string" && timestamp) {
    const existingTimestamp = values[existingIndex].match(/ · Fecha: (.+)$/)?.[1];
    if (!existingTimestamp || compareControlTimestamps(timestamp, existingTimestamp) > 0) {
      values[existingIndex] = value;
    }
  }
  controlValues.set(key, values);
}

function compareControlTimestamps(left: string, right: string): number {
  const parse = (value: string) => {
    const match = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}):(\d{2})$/.exec(value);
    if (!match) return Number.NaN;
    const [, day, month, year, hour, minute, second] = match;
    return Date.UTC(
      Number(year),
      Number(month) - 1,
      Number(day),
      Number(hour),
      Number(minute),
      Number(second),
    );
  };
  const leftTime = parse(left);
  const rightTime = parse(right);
  if (Number.isNaN(leftTime) || Number.isNaN(rightTime)) return 0;
  return leftTime - rightTime;
}

function getOperationsControlValues(controlRows: ReportRow[]) {
  const valuesByRoute = new Map<string, Map<string, string[]>>();
  for (const row of controlRows) {
    if (typeof row.route_id !== "string" || typeof row.control !== "string" || !row.control) {
      continue;
    }
    const area = typeof row.tipo_control === "string" ? row.tipo_control : "Control";
    const key = `${area}\u0000${row.control}`;
    const values = valuesByRoute.get(row.route_id) ?? new Map<string, string[]>();
    if (area === "Unidad") {
      addControlResult(
        values,
        key,
        row.resultado_unidad,
        row.fecha_hora_unidad,
        row.control_value_type,
      );
    } else {
      addControlResult(
        values,
        key,
        row.resultado_primer_control,
        row.fecha_hora_primer_control,
        row.control_value_type,
        "1.er control",
      );
      addControlResult(
        values,
        key,
        row.resultado_segundo_control,
        row.fecha_hora_segundo_control,
        row.control_value_type,
        "2.º control",
      );
    }
    valuesByRoute.set(row.route_id, values);
  }
  return valuesByRoute;
}

const operationsStatusQuery = `
  SELECT route.id AS route_id,
         route.route_code,
         to_char(route.scheduled_date, 'DD/MM/YYYY') AS fecha_programada,
         COALESCE(vehicle.plate, '') AS patente,
         COALESCE(carrier.name, route.carrier_company, vehicle.carrier_company, '') AS empresa_transporte,
         CASE
           WHEN route.status = 'cancelada' THEN 'Cancelado'
           WHEN closure.id IS NOT NULL THEN 'Viaje cerrado por operador de tráfico'
           WHEN route.status = 'completada' AND EXISTS (
             SELECT 1 FROM remitos incident_remito
             WHERE incident_remito.tenant_id = route.tenant_id
               AND (
                 (incident_remito.route_id = route.id
                   AND incident_remito.status IN ('parcial', 'rechazado'))
                 OR EXISTS (
                   SELECT 1 FROM delivery_events historical_event
                   WHERE historical_event.tenant_id = route.tenant_id
                     AND historical_event.route_id = route.id
                     AND historical_event.remito_id = incident_remito.id
                     AND historical_event.status = 'rechazado_total'
                 )
               )
           ) THEN 'Con incidencia'
           WHEN route.status = 'completada' THEN 'Entregado'
           WHEN route.status = 'en_curso' AND EXISTS (
             SELECT 1 FROM route_operational_incidents route_incident
             WHERE route_incident.tenant_id = route.tenant_id
               AND route_incident.route_id = route.id
           )
             THEN 'Incidencia en calle'
           WHEN route.status = 'en_curso' AND EXISTS (
             SELECT 1
             FROM remitos incident_remito
             WHERE incident_remito.tenant_id = route.tenant_id
               AND (
                 (incident_remito.route_id = route.id
                   AND incident_remito.status IN ('parcial', 'rechazado'))
                 OR EXISTS (
                   SELECT 1 FROM delivery_events historical_event
                   WHERE historical_event.tenant_id = route.tenant_id
                     AND historical_event.route_id = route.id
                     AND historical_event.remito_id = incident_remito.id
                     AND historical_event.status = 'rechazado_total'
                 )
               )
           ) THEN 'Con incidencia'
           WHEN route.status = 'en_curso'
             AND EXISTS (SELECT 1 FROM delivery_events route_event
                         WHERE route_event.tenant_id = route.tenant_id
                           AND route_event.route_id = route.id)
             AND NOT EXISTS (SELECT 1 FROM remitos pending_remito
                             WHERE pending_remito.tenant_id = route.tenant_id
                               AND pending_remito.route_id = route.id
                               AND pending_remito.status NOT IN ('entregado', 'parcial', 'rechazado'))
             THEN 'Entregado'
           WHEN route.status = 'en_curso' THEN 'En tránsito'
           WHEN audit.status = 'en_espera_segundo_control' THEN 'En muelle'
           WHEN route.status = 'planificada' AND audit.id IS NOT NULL THEN 'En preparación'
           WHEN route.status = 'planificada' THEN 'Programado'
           ELSE route.status
         END AS estado_viaje,
         route.status AS estado_interno,
         closure.reason AS motivo_cierre_operador,
         closer.full_name AS cerrado_por,
         to_char(closure.closed_at, 'DD/MM/YYYY HH24:MI:SS') AS cerrado_en,
         rem.id AS remito_id,
         rem.remito_number AS numero_remito,
         rem.client_name AS cliente,
         rem.address AS destino,
         CASE COALESCE(delivery.status, rem.status)
           WHEN 'entregado' THEN 'Entregado'
           WHEN 'entregado_conforme' THEN 'Entregado'
           WHEN 'parcial' THEN 'Entrega parcial'
           WHEN 'entrega_parcial' THEN 'Entrega parcial'
           WHEN 'rechazado' THEN 'No entregado'
           WHEN 'rechazado_total' THEN 'No entregado'
           WHEN 'asignado' THEN 'Asignado'
           WHEN 'pendiente' THEN 'Pendiente'
           ELSE COALESCE(rem.status, 'Sin remitos')
         END AS estado_entrega,
         delivery.reason_code AS codigo_novedad,
         delivery.custom_reason AS detalle_novedad,
         operator.full_name AS operador_entrega,
         to_char(delivery.event_timestamp_utc, 'DD/MM/YYYY HH24:MI:SS') AS entrega_reportada_en,
         latest_incident.incident_type AS tipo_incidencia,
         latest_incident.details AS detalle_incidencia,
         to_char(latest_incident.reported_at, 'DD/MM/YYYY HH24:MI:SS') AS incidencia_reportada_en,
         incident_reporter.full_name AS incidencia_reportada_por,
         latest_incident.impact_delay_minutes AS demora_estimada_minutos,
         latest_incident.delivery_point_cancelled AS punto_entrega_anulado,
         latest_event.from_status AS estado_anterior,
         latest_event.reason AS motivo_ultimo_evento,
         latest_event.changed_by_name AS operador_estado,
         to_char(latest_event.changed_at, 'DD/MM/YYYY HH24:MI:SS') AS estado_actualizado_en
  FROM routes route
  LEFT JOIN vehicles vehicle
    ON vehicle.id = route.vehicle_id AND vehicle.tenant_id = route.tenant_id
  LEFT JOIN carrier_companies carrier
    ON carrier.id = route.carrier_id AND carrier.tenant_id = route.tenant_id
  LEFT JOIN LATERAL (
    SELECT closure.id, closure.reason, closure.closed_at, closure.closed_by
    FROM route_administrative_closures closure
    WHERE closure.tenant_id = route.tenant_id AND closure.route_id = route.id
    ORDER BY closure.closed_at DESC
    LIMIT 1
  ) closure ON TRUE
  LEFT JOIN users closer
    ON closer.id = closure.closed_by AND closer.tenant_id = route.tenant_id
  LEFT JOIN LATERAL (
    SELECT audit.id, audit.status
    FROM dispatch_audits audit
    WHERE audit.tenant_id = route.tenant_id AND audit.route_id = route.id
    ORDER BY audit.created_at DESC, audit.id DESC
    LIMIT 1
  ) audit ON TRUE
  LEFT JOIN remitos rem
    ON rem.tenant_id = route.tenant_id
   AND (
     rem.route_id = route.id
     OR EXISTS (
       SELECT 1 FROM delivery_events historical_event
       WHERE historical_event.tenant_id = route.tenant_id
         AND historical_event.route_id = route.id
         AND historical_event.remito_id = rem.id
         AND historical_event.status = 'rechazado_total'
     )
   )
  LEFT JOIN LATERAL (
    SELECT event.status, event.reason_code, event.custom_reason,
           event.recorded_by_user_id, event.driver_user_id, event.event_timestamp_utc
    FROM delivery_events event
    WHERE event.tenant_id = route.tenant_id AND event.route_id = route.id
      AND event.remito_id = rem.id
    ORDER BY event.event_timestamp_utc DESC, event.id DESC
    LIMIT 1
  ) delivery ON TRUE
  LEFT JOIN users operator
    ON operator.id = COALESCE(delivery.recorded_by_user_id, delivery.driver_user_id)
   AND operator.tenant_id = route.tenant_id
  LEFT JOIN LATERAL (
    SELECT incident.id, incident.incident_type, incident.details, incident.reported_at,
           incident.reported_by, incident.impact_delay_minutes,
           incident.delivery_point_cancelled
    FROM route_operational_incidents incident
    WHERE incident.tenant_id = route.tenant_id
      AND incident.route_id = route.id
      AND (incident.remito_id IS NULL OR incident.remito_id = rem.id)
    ORDER BY incident.reported_at DESC, incident.id DESC
    LIMIT 1
  ) latest_incident ON TRUE
  LEFT JOIN users incident_reporter
    ON incident_reporter.id = latest_incident.reported_by
   AND incident_reporter.tenant_id = route.tenant_id
  LEFT JOIN LATERAL (
    SELECT event.from_status, event.reason, event.changed_at,
           event.changed_by, changed_by.full_name AS changed_by_name
    FROM route_status_events event
    LEFT JOIN users changed_by
      ON changed_by.id = event.changed_by AND changed_by.tenant_id = event.tenant_id
    WHERE event.tenant_id = route.tenant_id AND event.route_id = route.id
    ORDER BY event.changed_at DESC, event.id DESC
    LIMIT 1
  ) latest_event ON TRUE
  WHERE route.tenant_id = $1
    AND route.scheduled_date BETWEEN $2::date AND $3::date
  ORDER BY route.scheduled_date, route.route_code, rem.stop_order NULLS LAST, rem.remito_number
  LIMIT $4
`;

const operationsIncidentQuery = `
  SELECT route.id AS route_id, route.route_code,
         to_char(route.scheduled_date, 'DD/MM/YYYY') AS fecha_programada,
         COALESCE(vehicle.plate, '') AS patente,
         COALESCE(carrier.name, route.carrier_company, vehicle.carrier_company, '') AS empresa_transporte,
         CASE
           WHEN route.status = 'cancelada' THEN 'Cancelado'
           WHEN closure.id IS NOT NULL THEN 'Viaje cerrado por operador de tráfico'
           WHEN route.status = 'completada' AND EXISTS (
             SELECT 1 FROM remitos incident_remito
             WHERE incident_remito.tenant_id = route.tenant_id
               AND incident_remito.status IN ('parcial', 'rechazado')
               AND (
                 incident_remito.route_id = route.id
                 OR EXISTS (
                   SELECT 1 FROM delivery_events historical_event
                   WHERE historical_event.tenant_id = route.tenant_id
                     AND historical_event.route_id = route.id
                     AND historical_event.remito_id = incident_remito.id
                     AND historical_event.status = 'rechazado_total'
                 )
               )
           ) THEN 'Con incidencia'
           WHEN route.status = 'en_curso' AND EXISTS (
             SELECT 1 FROM route_operational_incidents route_incident
             WHERE route_incident.tenant_id = route.tenant_id
               AND route_incident.route_id = route.id
           ) THEN 'Incidencia en calle'
           WHEN route.status = 'en_curso' THEN 'En tránsito'
           WHEN route.status = 'completada' THEN 'Entregado'
           WHEN audit.status = 'en_espera_segundo_control' THEN 'En muelle'
           WHEN audit.status IS NOT NULL THEN 'En preparación'
           WHEN route.status = 'planificada' THEN 'Programado'
           ELSE route.status
         END AS estado_viaje,
         rem.remito_number AS numero_remito,
         incident.incident_type AS tipo_incidencia,
         incident.details AS detalle,
         to_char(incident.reported_at, 'DD/MM/YYYY HH24:MI:SS') AS reportada_en,
         reporter.full_name AS reportada_por,
         incident.impact_delay_minutes AS demora_estimada_minutos,
         incident.delivery_point_cancelled AS punto_entrega_anulado
  FROM route_operational_incidents incident
  JOIN routes route ON route.id = incident.route_id AND route.tenant_id = incident.tenant_id
  LEFT JOIN vehicles vehicle ON vehicle.id = route.vehicle_id AND vehicle.tenant_id = route.tenant_id
  LEFT JOIN carrier_companies carrier ON carrier.id = route.carrier_id AND carrier.tenant_id = route.tenant_id
  LEFT JOIN remitos rem ON rem.id = incident.remito_id AND rem.tenant_id = incident.tenant_id
  LEFT JOIN users reporter ON reporter.id = incident.reported_by AND reporter.tenant_id = incident.tenant_id
  LEFT JOIN route_administrative_closures closure
    ON closure.route_id = route.id AND closure.tenant_id = route.tenant_id
  LEFT JOIN LATERAL (
    SELECT audit.status FROM dispatch_audits audit
    WHERE audit.route_id = route.id AND audit.tenant_id = route.tenant_id
    ORDER BY audit.created_at DESC, audit.id DESC LIMIT 1
  ) audit ON TRUE
  WHERE incident.tenant_id = $1
    AND route.scheduled_date BETWEEN $2::date AND $3::date
  ORDER BY incident.reported_at DESC, incident.id DESC
  LIMIT $4
`;

async function queryOperationsStatus(
  tenantId: string,
  fromIso: string,
  toIso: string,
  limit: number,
) {
  const [operations, incidents] = await Promise.all([
    pool.query<ReportRow>(operationsStatusQuery, [tenantId, fromIso, toIso, limit]),
    pool.query<ReportRow>(operationsIncidentQuery, [tenantId, fromIso, toIso, limit]),
  ]);
  return { operations: operations.rows, incidents: incidents.rows };
}

export const exportDeliveryReport: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const dateRange = getDateRange(req, res);

  if (!authenticatedUser || !dateRange) {
    return;
  }
  const { from, to, fromIso, toIso } = dateRange;

  try {
    const result = await pool.query<DeliveryReportRow>(
      `WITH unique_delivery_events AS (
         SELECT DISTINCT ON (
           de.remito_id,
           de.route_id,
           (de.event_timestamp_utc AT TIME ZONE 'UTC')::date
         )
           (de.event_timestamp_utc AT TIME ZONE 'UTC')::date AS fecha_entrega,
           de.route_id,
           de.remito_id,
           de.status AS estado_entrega
         FROM delivery_events de
         WHERE de.tenant_id = $1
           AND de.event_timestamp_utc >= ($2::date::timestamp AT TIME ZONE 'UTC')
           AND de.event_timestamp_utc < (($3::date + 1)::timestamp AT TIME ZONE 'UTC')
         ORDER BY
           de.remito_id,
           de.route_id,
           (de.event_timestamp_utc AT TIME ZONE 'UTC')::date,
           de.event_timestamp_utc,
           de.id
       )
       SELECT
         to_char(e.fecha_entrega, 'DD/MM/YYYY') AS fecha_entrega,
         r.route_code AS codigo_hoja_ruta,
         rem.client_name AS cliente,
         r.carrier_company AS empresa_transporte,
         COUNT(e.remito_id)::int AS total_remitos,
         COALESCE(SUM(rem.packages_count), 0)::int AS total_bultos,
         COALESCE(SUM(rem.weight_kg), 0)::numeric(14, 2)::text AS peso_total_kg,
         COALESCE(SUM(rem.volume_m3), 0)::numeric(14, 3)::text AS volumen_total_m3,
         e.estado_entrega
       FROM unique_delivery_events e
       JOIN remitos rem
         ON rem.id = e.remito_id
        AND rem.tenant_id = $1
       JOIN routes r
         ON r.id = e.route_id
        AND r.tenant_id = $1
       GROUP BY e.fecha_entrega, r.id, r.route_code, rem.client_name,
                r.carrier_company, e.estado_entrega
       ORDER BY e.fecha_entrega, rem.client_name, r.route_code, e.estado_entrega
       LIMIT $4`,
      [authenticatedUser.tenantId, fromIso, toIso, maximumReportRows + 1],
    );

    await sendExcelReport(
      res,
      "Entregas",
      "reporte-entregas",
      from,
      to,
      [
        { header: "Fecha entrega (UTC)", key: "fecha_entrega", width: 20 },
        { header: "Código hoja de ruta", key: "codigo_hoja_ruta", width: 24 },
        { header: "Cliente", key: "cliente", width: 32 },
        { header: "Empresa transporte", key: "empresa_transporte", width: 30 },
        { header: "Total remitos", key: "total_remitos", width: 16 },
        { header: "Bultos", key: "total_bultos", width: 14 },
        { header: "Peso total (kg)", key: "peso_total_kg", width: 18 },
        { header: "Volumen total (m³)", key: "volumen_total_m3", width: 20 },
        { header: "Estado entrega", key: "estado_entrega", width: 22 },
      ],
      result.rows.map((row) => ({
        ...row,
        fecha_entrega: String(row.fecha_entrega),
        total_remitos: Number(row.total_remitos),
        total_bultos: Number(row.total_bultos),
        peso_total_kg: Number(row.peso_total_kg),
        volumen_total_m3: Number(row.volumen_total_m3),
      })),
    );
  } catch (error) {
    next(error);
  }
};

export const exportCarrierReport: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const dateRange = getDateRange(req, res);
  const carrierId = req.query.carrier_id;
  const uuidPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (typeof carrierId !== "string" || !uuidPattern.test(carrierId)) {
    res.status(400).json({ error: "Seleccioná una empresa transportista válida." });
    return;
  }
  if (!authenticatedUser || !dateRange) {
    return;
  }
  const { from, to, fromIso, toIso } = dateRange;

  try {
    const carrier = await pool.query<{ id: string }>(
      `SELECT id
       FROM carrier_companies
       WHERE id = $1 AND tenant_id = $2`,
      [carrierId, authenticatedUser.tenantId],
    );
    if (carrier.rowCount !== 1) {
      res.status(404).json({ error: "No se encontró la empresa transportista seleccionada." });
      return;
    }
    const result = await pool.query<ReportRow>(
      `WITH completed_routes AS (
         SELECT r.id AS route_id,
                r.tenant_id,
                r.route_code,
                r.vehicle_id,
                carrier.name AS empresa_transporte,
                COALESCE(closure.closed_at, completion.changed_at) AS closed_at,
                COALESCE(closure.closed_by, completion.changed_by) AS closed_by,
                CASE
                  WHEN closure.id IS NOT NULL THEN 'Cierre por operador de tráfico'
                  ELSE 'Cierre por rendición de entregas'
                END AS tipo_cierre
         FROM routes r
         JOIN carrier_companies carrier
           ON carrier.id = r.carrier_id
          AND carrier.tenant_id = r.tenant_id
         LEFT JOIN LATERAL (
           SELECT closure.id, closure.closed_at, closure.closed_by
           FROM route_administrative_closures closure
           WHERE closure.tenant_id = r.tenant_id
             AND closure.route_id = r.id
           LIMIT 1
         ) closure ON TRUE
         LEFT JOIN LATERAL (
           SELECT event.changed_at, event.changed_by
           FROM route_status_events event
           WHERE event.tenant_id = r.tenant_id
             AND event.route_id = r.id
             AND event.to_status = 'completada'
           ORDER BY event.changed_at DESC, event.id DESC
           LIMIT 1
         ) completion ON TRUE
         WHERE r.tenant_id = $1
           AND r.carrier_id = $4
           AND r.status = 'completada'
           AND COALESCE(closure.closed_at, completion.changed_at) >=
               ($2::date::timestamp AT TIME ZONE 'America/Argentina/Buenos_Aires')
           AND COALESCE(closure.closed_at, completion.changed_at) <
               (($3::date + 1)::timestamp AT TIME ZONE 'America/Argentina/Buenos_Aires')
       )
       SELECT route.route_code AS hoja_de_ruta,
              to_char(route.closed_at AT TIME ZONE 'America/Argentina/Buenos_Aires',
                      'DD/MM/YYYY HH24:MI:SS') AS cerrado_en,
              route.empresa_transporte,
              COALESCE(vehicle.plate, '') AS patente,
              COALESCE(NULLIF(btrim(vehicle.vehicle_type), ''), 'No especificado') AS tipo_vehiculo,
              COALESCE(closer.full_name, 'No registrado') AS cerrado_por,
              route.tipo_cierre,
              1 AS viajes_realizados,
              COALESCE(metrics.remitos_transportados, 0)::int AS remitos_transportados,
              COALESCE(metrics.bultos_movilizados, 0)::int AS bultos_movilizados,
              COALESCE(metrics.kg_movilizados, 0)::numeric(14, 2)::text AS kg_movilizados,
              COALESCE(metrics.volumen_movilizado, 0)::numeric(14, 3)::text AS volumen_movilizado_m3,
              COALESCE(metrics.entregados, 0)::int AS entregas_efectivas,
              COALESCE(metrics.parciales, 0)::int AS entregas_parciales,
              COALESCE(metrics.rechazados, 0)::int AS entregas_rechazadas
       FROM completed_routes route
       LEFT JOIN vehicles vehicle
         ON vehicle.id = route.vehicle_id AND vehicle.tenant_id = route.tenant_id
       LEFT JOIN users closer
         ON closer.id = route.closed_by AND closer.tenant_id = route.tenant_id
       LEFT JOIN LATERAL (
         SELECT COUNT(*) FILTER (WHERE operated.delivery_status IS NOT NULL)::int
                  AS remitos_transportados,
                COALESCE(SUM(operated.packages_count)
                  FILTER (WHERE operated.delivery_status IS NOT NULL), 0)::int
                  AS bultos_movilizados,
                COALESCE(SUM(operated.weight_kg)
                  FILTER (WHERE operated.delivery_status IS NOT NULL), 0)
                  AS kg_movilizados,
                COALESCE(SUM(operated.volume_m3)
                  FILTER (WHERE operated.delivery_status IS NOT NULL), 0)
                  AS volumen_movilizado,
                COUNT(*) FILTER (
                  WHERE operated.delivery_status = 'entregado_conforme'
                )::int AS entregados,
                COUNT(*) FILTER (
                  WHERE operated.delivery_status = 'entrega_parcial'
                )::int AS parciales,
                COUNT(*) FILTER (
                  WHERE operated.delivery_status = 'rechazado_total'
                )::int AS rechazados
         FROM (
           SELECT rem.packages_count,
                  rem.weight_kg,
                  rem.volume_m3,
                  COALESCE(
                    latest_delivery.status,
                    CASE rem.status
                      WHEN 'entregado' THEN 'entregado_conforme'
                      WHEN 'parcial' THEN 'entrega_parcial'
                      WHEN 'rechazado' THEN 'rechazado_total'
                      ELSE NULL
                    END
                  ) AS delivery_status
           FROM remitos rem
           LEFT JOIN LATERAL (
             SELECT event.status
             FROM delivery_events event
             WHERE event.tenant_id = route.tenant_id
               AND event.route_id = route.route_id
               AND event.remito_id = rem.id
             ORDER BY event.event_timestamp_utc DESC, event.id DESC
             LIMIT 1
           ) latest_delivery ON TRUE
           WHERE rem.tenant_id = route.tenant_id
             AND (
               rem.route_id = route.route_id
               OR EXISTS (
                 SELECT 1
                 FROM delivery_events route_delivery
                 WHERE route_delivery.tenant_id = route.tenant_id
                   AND route_delivery.route_id = route.route_id
                   AND route_delivery.remito_id = rem.id
               )
             )
         ) operated
       ) metrics ON TRUE
       ORDER BY route.closed_at, route.route_code
       LIMIT $5`,
      [authenticatedUser.tenantId, fromIso, toIso, carrierId, maximumReportRows + 1],
    );

    await sendExcelReport(
      res,
      "Liquidación transportista",
      "liquidacion-transportista",
      from,
      to,
      [
        { header: "Hoja de ruta", key: "hoja_de_ruta", width: 24 },
        { header: "Fecha y hora de cierre", key: "cerrado_en", width: 24 },
        { header: "Empresa transportista", key: "empresa_transporte", width: 30 },
        { header: "Patente", key: "patente", width: 16 },
        { header: "Tipo de vehículo", key: "tipo_vehiculo", width: 24 },
        { header: "Cerrado por", key: "cerrado_por", width: 28 },
        { header: "Tipo de cierre", key: "tipo_cierre", width: 34 },
        { header: "Viajes realizados", key: "viajes_realizados", width: 18 },
        { header: "Remitos transportados", key: "remitos_transportados", width: 24 },
        { header: "Bultos movilizados", key: "bultos_movilizados", width: 20 },
        { header: "Kg movilizados", key: "kg_movilizados", width: 18 },
        { header: "Volumen movilizado (m³)", key: "volumen_movilizado_m3", width: 24 },
        { header: "Entregas efectivas", key: "entregas_efectivas", width: 20 },
        { header: "Entregas parciales", key: "entregas_parciales", width: 20 },
        { header: "Entregas rechazadas", key: "entregas_rechazadas", width: 22 },
      ],
      result.rows.map((row) => ({
        ...row,
        viajes_realizados: Number(row.viajes_realizados),
        remitos_transportados: Number(row.remitos_transportados),
        bultos_movilizados: Number(row.bultos_movilizados),
        kg_movilizados: Number(row.kg_movilizados),
        volumen_movilizado_m3: Number(row.volumen_movilizado_m3),
        entregas_efectivas: Number(row.entregas_efectivas),
        entregas_parciales: Number(row.entregas_parciales),
        entregas_rechazadas: Number(row.entregas_rechazadas),
      })),
    );
  } catch (error) {
    next(error);
  }
};

export const exportDockDwellReport: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const dateRange = getDateRange(req, res);
  if (!authenticatedUser || !dateRange) return;
  const { from, to, fromIso, toIso } = dateRange;

  const rawThreshold = process.env.DOCK_DWELL_ALERT_MINUTES;
  const alertThresholdMinutes = rawThreshold === undefined ? 60 : Number(rawThreshold);
  if (!Number.isFinite(alertThresholdMinutes) || alertThresholdMinutes <= 0) {
    next(new Error("DOCK_DWELL_ALERT_MINUTES debe ser un número mayor que cero."));
    return;
  }

  try {
    const result = await pool.query<ReportRow>(
      `WITH completed_visits AS (
         SELECT visit.route_id, visit.tenant_id, visit.client_id,
                visit.client_warehouse_id, visit.arrival_at, visit.departed_at,
                MIN(rem.address) AS address
         FROM route_stop_visits visit
         JOIN remitos rem
           ON rem.id::text = visit.stop_key AND rem.tenant_id = visit.tenant_id
         WHERE visit.tenant_id = $1 AND visit.departed_at IS NOT NULL
           AND visit.arrival_at >= $2::date
           AND visit.arrival_at < ($3::date + 1)
         GROUP BY visit.route_id, visit.tenant_id, visit.client_id,
                  visit.client_warehouse_id, visit.arrival_at, visit.departed_at,
                  COALESCE(
                    'warehouse:' || visit.client_warehouse_id::text,
                    'client-address:' || COALESCE(visit.client_id::text, '') || ':' ||
                      lower(btrim(rem.address))
                  )
       )
       SELECT COALESCE(customer.client_name, 'Cliente no identificado') AS cliente,
              COALESCE(warehouse.branch_name, visit.address, 'Destino sin sucursal') AS destino,
              COUNT(*)::int AS visitas_completadas,
              ROUND(AVG(EXTRACT(EPOCH FROM (visit.departed_at - visit.arrival_at)) / 60))::int
                AS demora_promedio_minutos,
              MAX(ROUND(EXTRACT(EPOCH FROM (visit.departed_at - visit.arrival_at)) / 60))::int
                AS demora_maxima_minutos
       FROM completed_visits visit
       LEFT JOIN clients customer
         ON customer.id = visit.client_id AND customer.tenant_id = visit.tenant_id
       LEFT JOIN client_warehouses warehouse
         ON warehouse.id = visit.client_warehouse_id
       GROUP BY customer.client_name, warehouse.branch_name, visit.address
       ORDER BY AVG(EXTRACT(EPOCH FROM (visit.departed_at - visit.arrival_at)) / 60) DESC
       LIMIT $4`,
      [authenticatedUser.tenantId, fromIso, toIso, maximumReportRows + 1],
    );
    await sendExcelReport(
      res,
      "Demora darsena",
      "reporte-demora-darsena",
      from,
      to,
      [
        { header: "Cliente", key: "cliente", width: 34 },
        { header: "Sucursal / destino", key: "destino", width: 42 },
        { header: "Visitas completas", key: "visitas_completadas", width: 20 },
        { header: "Demora promedio (min)", key: "demora_promedio_minutos", width: 24 },
        { header: "Demora máxima (min)", key: "demora_maxima_minutos", width: 22 },
        { header: "Alerta", key: "alerta", width: 18 },
      ],
      result.rows.map((row) => ({
        ...row,
        visitas_completadas: Number(row.visitas_completadas),
        demora_promedio_minutos: Number(row.demora_promedio_minutos),
        demora_maxima_minutos: Number(row.demora_maxima_minutos),
        alerta: Number(row.demora_promedio_minutos) >= alertThresholdMinutes
          ? `Demora alta (>= ${alertThresholdMinutes} min)`
          : "Normal",
      })),
    );
  } catch (error) {
    next(error);
  }
};

export const exportNonconformityReport: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const dateRange = getDateRange(req, res);
  if (!authenticatedUser || !dateRange) return;
  const { from, to, fromIso, toIso } = dateRange;

  try {
    const result = await pool.query<{
      created_at: Date | string;
      carrier_company: string;
      route_code: string;
      plate: string;
      driver_name: string;
      vtv_valid: boolean;
      insurance_valid: boolean;
      license_valid: boolean;
      comments: string;
      created_by_name: string | null;
    }>(
      `SELECT report.created_at,
              COALESCE(NULLIF(report.carrier_company, ''), carrier.name,
                       vehicle.carrier_company, 'Flota Propia') AS carrier_company,
              route.route_code,
              report.plate,
              report.driver_name,
              report.vtv_valid,
              report.insurance_valid,
              report.license_valid,
              report.comments,
              inspector.full_name AS created_by_name
       FROM dock_nonconformity_reports report
       JOIN routes route
         ON route.id = report.route_id AND route.tenant_id = report.tenant_id
       LEFT JOIN vehicles vehicle
         ON vehicle.id = report.vehicle_id AND vehicle.tenant_id = report.tenant_id
       LEFT JOIN carrier_companies carrier
         ON carrier.id = COALESCE(report.carrier_id, vehicle.carrier_id)
        AND carrier.tenant_id = report.tenant_id
       LEFT JOIN users inspector
         ON inspector.id = report.created_by AND inspector.tenant_id = report.tenant_id
       WHERE report.tenant_id = $1
         AND report.created_at >= $2::date
         AND report.created_at < ($3::date + 1)
       ORDER BY report.created_at DESC, report.id DESC
       LIMIT $4`,
      [authenticatedUser.tenantId, fromIso, toIso, maximumReportRows + 1],
    );
    if (result.rows.length > maximumReportRows) {
      res.status(413).json({
        error: `El reporte supera el límite de ${maximumReportRows} filas. Reducí el rango de fechas.`,
      });
      return;
    }

    const paragraphs: Paragraph[] = [
      new Paragraph({
        heading: "Title",
        children: [new TextRun({ text: "Informes de no conformidad", bold: true })],
      }),
      new Paragraph({ text: `Período: ${from} a ${to}` }),
      new Paragraph({ text: `Informes registrados: ${result.rows.length}` }),
      new Paragraph({ text: "" }),
    ];
    for (const [index, report] of result.rows.entries()) {
      const createdAt = new Date(report.created_at);
      const formattedDate = Number.isNaN(createdAt.getTime())
        ? String(report.created_at)
        : new Intl.DateTimeFormat("es-AR", {
            day: "2-digit",
            month: "2-digit",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          }).format(createdAt);
      const deviations = [
        !report.vtv_valid && "VTV",
        !report.insurance_valid && "Seguro",
        !report.license_valid && "Licencia",
      ].filter(Boolean).join(", ");
      paragraphs.push(
        new Paragraph({
          heading: "Heading2",
          children: [new TextRun({ text: `${index + 1}. ${report.route_code} · ${formattedDate}`, bold: true })],
        }),
        new Paragraph({
          children: [
            new TextRun({ text: "Empresa transportista: ", bold: true }),
            new TextRun(report.carrier_company),
            new TextRun({ text: "   Unidad: ", bold: true }),
            new TextRun(report.plate),
            new TextRun({ text: "   Chofer: ", bold: true }),
            new TextRun(report.driver_name),
          ],
        }),
        new Paragraph({
          children: [
            new TextRun({ text: "Desvíos: ", bold: true }),
            new TextRun(deviations || "Sin detalle"),
            new TextRun({ text: "   Registrado por: ", bold: true }),
            new TextRun(report.created_by_name || "—"),
          ],
        }),
        new Paragraph({
          children: [
            new TextRun({ text: "Motivo / observaciones: ", bold: true }),
            new TextRun(report.comments),
          ],
        }),
        new Paragraph({ text: "" }),
      );
    }

    const document = new Document({
      sections: [{
        properties: { page: { size: { orientation: PageOrientation.LANDSCAPE } } },
        children: paragraphs,
      }],
    });
    const file = await Packer.toBuffer(document);
    res
      .status(200)
      .setHeader(
        "Content-Type",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      )
      .setHeader(
        "Content-Disposition",
        `attachment; filename="informe-no-conformidades-${fromIso}-${toIso}.docx"`,
      )
      .send(file);
  } catch (error) {
    next(error);
  }
};

export const exportOperationsReport: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const dateRange = getDateRange(req, res);
  if (!authenticatedUser || !dateRange) {
    return;
  }
  const { from, to, fromIso, toIso } = dateRange;

  try {
    const [result, statusData] = await Promise.all([
      queryOperationsExportReport(
        authenticatedUser.tenantId,
        fromIso,
        toIso,
        maximumReportRows + 1,
      ),
      queryOperationsStatus(
        authenticatedUser.tenantId,
        fromIso,
        toIso,
        maximumReportRows + 1,
      ),
    ]);

    if (result.rows.length > maximumReportRows) {
      res.status(413).json({
        error: `El reporte supera el límite de ${maximumReportRows} filas. Reducí el rango de fechas.`,
      });
      return;
    }

    const routeIds = result.rows.flatMap((row) =>
      typeof row.route_id === "string" ? [row.route_id] : [],
    );
    const controlDetails = routeIds.length > 0
      ? await queryOperationsControlDetails(
          authenticatedUser.tenantId,
          fromIso,
          toIso,
          routeIds,
        )
      : { rows: [] as ReportRow[] };
    const controlColumnsByKey = getOperationsControlColumns(controlDetails.rows);
    const controlValuesByRoute = getOperationsControlValues(controlDetails.rows);
    const columns = [
      { header: "Hoja de ruta", key: "route_code", width: 24 },
      { header: "Fecha programada", key: "fecha_programada", width: 20 },
      { header: "Patente", key: "patente", width: 16 },
      { header: "Empresa transporte", key: "empresa_transporte", width: 28 },
      ...[...controlColumnsByKey].map(([key, header], index) => ({
        header,
        key: `control_${index}`,
        width: 28,
        wrapText: true,
      })),
      { header: "Modalidad de auditoría", key: "modalidad_auditoria", width: 22 },
      { header: "Estado general del control", key: "estado_auditoria_anden", width: 28 },
      { header: "Observaciones", key: "observaciones", width: 48 },
    ];
    if (columns.length > 16_384) {
      res.status(413).json({
        error: "El reporte tiene demasiados controles para incluirlos en una sola hoja de Excel.",
      });
      return;
    }
    const rows = result.rows.map((row) => {
      const { route_id: routeId, ...route } = row;
      const values = typeof routeId === "string" ? controlValuesByRoute.get(routeId) : undefined;
      const controlCells = Object.fromEntries(
        [...controlColumnsByKey.keys()].map((key, index) => [
          `control_${index}`,
          values?.get(key)?.join("\n") ?? null,
        ]),
      );
      return { ...route, ...controlCells };
    });

    await sendExcelReport(
      res,
      "Operaciones",
      "reporte-operaciones",
      from,
      to,
      columns,
      rows,
      [
        {
          name: "Viajes y entregas",
          columns: [
            { header: "Hoja de ruta", key: "route_code", width: 24 },
            { header: "Fecha programada", key: "fecha_programada", width: 20 },
            { header: "Patente", key: "patente", width: 16 },
            { header: "Transportista", key: "empresa_transporte", width: 30 },
            { header: "Estado del viaje", key: "estado_viaje", width: 38 },
            { header: "Estado interno", key: "estado_interno", width: 18 },
            { header: "Remito", key: "numero_remito", width: 20 },
            { header: "Cliente", key: "cliente", width: 30 },
            { header: "Destino", key: "destino", width: 40 },
            { header: "Estado de entrega", key: "estado_entrega", width: 22 },
            { header: "Código novedad", key: "codigo_novedad", width: 20 },
            { header: "Detalle novedad", key: "detalle_novedad", width: 42 },
            { header: "Operador entrega", key: "operador_entrega", width: 28 },
            { header: "Entrega reportada", key: "entrega_reportada_en", width: 24 },
            { header: "Motivo cierre por tráfico", key: "motivo_cierre_operador", width: 48 },
            { header: "Cerrado por", key: "cerrado_por", width: 28 },
            { header: "Cerrado en", key: "cerrado_en", width: 24 },
          ],
          rows: statusData.operations,
        },
        {
          name: "Incidencias en calle",
          columns: [
            { header: "Hoja de ruta", key: "route_code", width: 24 },
            { header: "Fecha programada", key: "fecha_programada", width: 20 },
            { header: "Patente", key: "patente", width: 16 },
            { header: "Transportista", key: "empresa_transporte", width: 30 },
            { header: "Estado del viaje", key: "estado_viaje", width: 38 },
            { header: "Remito", key: "numero_remito", width: 20 },
            { header: "Tipo de incidencia", key: "tipo_incidencia", width: 24 },
            { header: "Detalle", key: "detalle", width: 48 },
            { header: "Reportada en", key: "reportada_en", width: 24 },
            { header: "Reportada por", key: "reportada_por", width: 28 },
            { header: "Demora estimada (min)", key: "demora_estimada_minutos", width: 24 },
            { header: "Punto de entrega anulado", key: "punto_entrega_anulado", width: 26 },
          ],
          rows: statusData.incidents,
        },
      ],
    );
  } catch (error) {
    next(error);
  }
};

export const exportClientReport: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const dateRange = getDateRange(req, res);
  if (!authenticatedUser || !dateRange) {
    return;
  }
  const { from, to, fromIso, toIso } = dateRange;

  try {
    const result = await pool.query<ReportRow>(
      `SELECT
         rem.client_name AS cliente,
         COUNT(rem.id)::int AS total_remitos_asignados,
         COALESCE(SUM(rem.packages_count), 0)::int AS total_bultos,
         COUNT(*) FILTER (WHERE rem.status = 'entregado')::int AS entregas_exitosas,
         COUNT(*) FILTER (WHERE rem.status = 'rechazado')::int AS entregas_rechazadas,
         COUNT(*) FILTER (WHERE rem.status = 'parcial')::int AS entregas_parciales,
         COUNT(*) FILTER (
           WHERE rem.status NOT IN ('entregado', 'rechazado', 'parcial')
         )::int AS entregas_pendientes,
         COALESCE(
           SUM(rem.weight_kg) FILTER (WHERE rem.status = 'entregado'),
           0
         )::numeric(14, 2)::text AS peso_total_entregado_kg,
         COALESCE(SUM(rem.weight_kg), 0)::numeric(14, 2)::text AS peso_total_asignado_kg
       FROM remitos rem
       LEFT JOIN routes r ON r.id = rem.route_id AND r.tenant_id = rem.tenant_id
       WHERE rem.tenant_id = $1
         AND COALESCE(r.scheduled_date, rem.created_at::date)
             BETWEEN $2::date AND $3::date
       GROUP BY rem.client_name
       ORDER BY rem.client_name
       LIMIT $4`,
      [authenticatedUser.tenantId, fromIso, toIso, maximumReportRows + 1],
    );

    await sendExcelReport(
      res,
      "Clientes",
      "reporte-clientes",
      from,
      to,
      [
        { header: "Cliente", key: "cliente", width: 32 },
        { header: "Remitos asignados", key: "total_remitos_asignados", width: 22 },
        { header: "Bultos", key: "total_bultos", width: 14 },
        { header: "Entregas exitosas", key: "entregas_exitosas", width: 20 },
        { header: "Entregas rechazadas", key: "entregas_rechazadas", width: 22 },
        { header: "Entregas parciales", key: "entregas_parciales", width: 20 },
        { header: "Pendientes", key: "entregas_pendientes", width: 16 },
        { header: "Peso entregado (kg)", key: "peso_total_entregado_kg", width: 22 },
        { header: "Peso total asignado (kg)", key: "peso_total_asignado_kg", width: 25 },
      ],
      result.rows.map((row) => ({
        ...row,
        total_remitos_asignados: Number(row.total_remitos_asignados),
        total_bultos: Number(row.total_bultos),
        entregas_exitosas: Number(row.entregas_exitosas),
        entregas_rechazadas: Number(row.entregas_rechazadas),
        entregas_parciales: Number(row.entregas_parciales),
        entregas_pendientes: Number(row.entregas_pendientes),
        peso_total_entregado_kg: Number(row.peso_total_entregado_kg),
        peso_total_asignado_kg: Number(row.peso_total_asignado_kg),
      })),
    );
  } catch (error) {
    next(error);
  }
};

export const exportReportToExcel: RequestHandler = (req, res, next) => {
  const reportType = req.query.report_type;
  if (typeof reportType !== "string") {
    res.status(400).json({
      error: "Se requiere report_type: fechas_entrega, empresa_transporte, control_deposito o control_cliente.",
    });
    return;
  }

  const reports: Record<string, RequestHandler> = {
    fechas_entrega: exportDeliveryReport,
    empresa_transporte: exportCarrierReport,
    control_deposito: exportOperationsReport,
    control_cliente: exportClientReport,
  };
  const reportHandler = reports[reportType];
  if (!reportHandler) {
    res.status(400).json({ error: "Tipo de reporte no válido." });
    return;
  }

  reportHandler(req, res, next);
};
