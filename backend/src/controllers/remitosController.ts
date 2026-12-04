import type { RequestHandler } from "express";
import ExcelJS from "exceljs";
import type { PoolClient } from "pg";
import pool from "../config/db";
import {
  processPendingRemitoLimitAlerts,
  recordRemitoLimitAlert,
} from "../services/remitoLimitAlerts";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const maximumRows = 5000;

function getOptionalNonNegativeNumber(value: unknown): number | undefined | null {
  if (value === undefined || value === null || value === "") return 0;
  if (typeof value !== "number" && typeof value !== "string") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function isOptionalUuid(value: unknown): value is string | null | undefined {
  return value === undefined || value === null ||
    (typeof value === "string" && uuidPattern.test(value));
}

export const createManualRemito: RequestHandler = async (req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  const {
    remito_number: rawRemitoNumber,
    client_name: rawClientName,
    address: rawAddress,
    weight_kg: rawWeight,
    volume_m3: rawVolume,
    packages_count: rawPackages,
    pallets_count: rawPallets,
    origin_warehouse_id: originWarehouseId,
    client_id: clientId,
    client_warehouse_id: clientWarehouseId,
  } = req.body ?? {};
  const remitoNumber =
    typeof rawRemitoNumber === "string" ? rawRemitoNumber.trim() : "";
  const clientName = typeof rawClientName === "string" ? rawClientName.trim() : "";
  const address = typeof rawAddress === "string" ? rawAddress.trim() : "";
  const weight = getOptionalNonNegativeNumber(rawWeight);
  const volume = getOptionalNonNegativeNumber(rawVolume);
  const packages = getOptionalNonNegativeNumber(rawPackages);
  const pallets = getOptionalNonNegativeNumber(rawPallets);

  if (
    !authenticatedUser ||
    remitoNumber.length === 0 ||
    remitoNumber.length > 100 ||
    clientName.length === 0 ||
    clientName.length > 255 ||
    address.length === 0 ||
    address.length > 10_000 ||
    rawWeight === undefined ||
    rawWeight === null ||
    rawWeight === "" ||
    (typeof rawWeight === "string" && rawWeight.trim() === "") ||
    weight === null ||
    volume === null ||
    packages === null ||
    pallets === null ||
    !Number.isInteger(packages) ||
    !Number.isInteger(pallets) ||
    !isOptionalUuid(originWarehouseId) ||
    !isOptionalUuid(clientId) ||
    !isOptionalUuid(clientWarehouseId) ||
    (clientWarehouseId && !clientId)
  ) {
    res.status(400).json({
      error:
        "Datos inválidos. Se requieren número de remito, cliente y dirección; peso, volumen, bultos, pallets y referencias deben ser válidos.",
    });
    return;
  }

  let client: PoolClient | undefined;
  let transactionStarted = false;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    transactionStarted = true;

    const tenantResult = await client.query<{ max_monthly_remitos: number }>(
      "SELECT max_monthly_remitos FROM tenants WHERE id = $1 FOR UPDATE",
      [authenticatedUser.tenantId],
    );
    if (tenantResult.rowCount !== 1) {
      throw new Error("No se encontró la empresa asociada al usuario autenticado.");
    }

    if (originWarehouseId) {
      const warehouse = await client.query(
        "SELECT 1 FROM tenant_warehouses WHERE id = $1 AND tenant_id = $2",
        [originWarehouseId, authenticatedUser.tenantId],
      );
      if (warehouse.rowCount !== 1) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        res.status(400).json({ error: "El depósito de origen no pertenece a la empresa." });
        return;
      }
    }
    if (clientId) {
      const enterpriseClient = await client.query(
        "SELECT 1 FROM clients WHERE id = $1 AND tenant_id = $2",
        [clientId, authenticatedUser.tenantId],
      );
      if (enterpriseClient.rowCount !== 1) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        res.status(400).json({ error: "El cliente no pertenece a la empresa." });
        return;
      }
    }
    if (clientWarehouseId) {
      const warehouse = await client.query(
        `SELECT 1
         FROM client_warehouses cw
         JOIN clients c ON c.id = cw.client_id
         WHERE cw.id = $1 AND cw.client_id = $2 AND c.tenant_id = $3`,
        [clientWarehouseId, clientId, authenticatedUser.tenantId],
      );
      if (warehouse.rowCount !== 1) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        res.status(400).json({ error: "La sucursal no pertenece al cliente indicado." });
        return;
      }
    }

    const inserted = await client.query<{ id: string }>(
      `INSERT INTO remitos
        (tenant_id, remito_number, client_name, address, weight_kg, volume_m3,
         packages_count, pallets_count, origin_warehouse_id, client_id, client_warehouse_id, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'pendiente')
       RETURNING id`,
      [
        authenticatedUser.tenantId,
        remitoNumber,
        clientName,
        address,
        weight,
        volume,
        packages ?? 0,
        pallets ?? 0,
        originWarehouseId ?? null,
        clientId ?? null,
        clientWarehouseId ?? null,
      ],
    );
    const monthlyCount = await client.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM remitos
       WHERE tenant_id = $1
         AND created_at >= date_trunc('month', CURRENT_DATE)
         AND created_at < date_trunc('month', CURRENT_DATE) + INTERVAL '1 month'`,
      [authenticatedUser.tenantId],
    );
    await recordRemitoLimitAlert(
      client,
      authenticatedUser.tenantId,
      tenantResult.rows[0].max_monthly_remitos,
      Number(monthlyCount.rows[0].count),
    );

    await client.query("COMMIT");
    transactionStarted = false;
    setImmediate(() => {
      void processPendingRemitoLimitAlerts().catch((error: unknown) => {
        console.error("No se pudieron procesar alertas comerciales pendientes:", error);
      });
    });
    res.status(201).json({
      message: "Remito creado correctamente.",
      remito_id: inserted.rows[0].id,
    });
  } catch (error) {
    if (transactionStarted && client) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        next(rollbackError);
        return;
      }
    }
    next(error);
  } finally {
    client?.release();
  }
};

export const getPendingRemitos: RequestHandler = async (_req, res, next) => {
  const authenticatedUser = res.locals.authenticatedUser;
  if (!authenticatedUser) {
    res.status(401).json({ error: "Se requiere autenticación." });
    return;
  }

  try {
    const result = await pool.query(
      `SELECT
         id,
         remito_number,
         client_name,
         address,
         weight_kg,
         volume_m3,
         packages_count,
         pallets_count,
         status,
         created_at
       FROM remitos
       WHERE tenant_id = $1 AND route_id IS NULL
       ORDER BY created_at DESC, remito_number
       LIMIT 500`,
      [authenticatedUser.tenantId],
    );
    res.status(200).json({ remitos: result.rows });
  } catch (error) {
    next(error);
  }
};

function getCellText(row: ExcelJS.Row, column: number): string {
  return row.getCell(column).text.trim();
}

function getNonNegativeNumber(
  row: ExcelJS.Row,
  column: number,
): number | undefined {
  const cell = row.getCell(column);
  if (cell.value === null || cell.value === undefined || cell.text.trim() === "") {
    return undefined;
  }

  const value =
    typeof cell.value === "number" ? cell.value : Number(cell.text.trim());
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

export const importRemitosFromExcel: RequestHandler = async (req, res, next) => {
  try {
    if (!req.file) {
      res.status(400).json({ error: "No se ha proporcionado ningún archivo Excel." });
      return;
    }

    const authenticatedUser = res.locals.authenticatedUser;
    const requestedTenantId = req.body.tenant_id;
    if (
      !authenticatedUser ||
      (requestedTenantId !== undefined &&
        (typeof requestedTenantId !== "string" ||
          !uuidPattern.test(requestedTenantId) ||
          requestedTenantId !== authenticatedUser.tenantId))
    ) {
      res.status(400).json({ error: "El tenant_id falta o no coincide con tu usuario." });
      return;
    }

    const workbook = new ExcelJS.Workbook();
    try {
      const workbookBuffer = new ArrayBuffer(req.file.buffer.byteLength);
      new Uint8Array(workbookBuffer).set(req.file.buffer);
      await workbook.xlsx.load(workbookBuffer);
    } catch {
      res.status(400).json({ error: "El archivo no es un Excel .xlsx válido." });
      return;
    }

    const worksheet = workbook.worksheets[0];
    if (!worksheet || worksheet.rowCount < 2) {
      res.status(400).json({ error: "El archivo Excel está vacío o no contiene filas de datos." });
      return;
    }

    const headerRow = worksheet.getRow(1);
    const headers = new Map<string, number>();
    headerRow.eachCell({ includeEmpty: false }, (cell, column) => {
      const header = cell.text.trim().toLowerCase();
      if (header) {
        headers.set(header, column);
      }
    });

    const requiredHeaders = ["remito_number", "client_name", "address", "weight_kg"];
    const missingHeaders = requiredHeaders.filter((header) => !headers.has(header));
    if (missingHeaders.length > 0) {
      res.status(400).json({
        error: `Faltan columnas obligatorias: ${missingHeaders.join(", ")}.`,
      });
      return;
    }

    if (worksheet.rowCount - 1 > maximumRows) {
      res.status(400).json({
        error: `El archivo supera el límite de ${maximumRows} filas de datos.`,
      });
      return;
    }

    const remitoNumberColumn = headers.get("remito_number")!;
    const clientNameColumn = headers.get("client_name")!;
    const addressColumn = headers.get("address")!;
    const weightColumn = headers.get("weight_kg");
    const volumeColumn = headers.get("volume_m3");
    const packagesColumn = headers.get("packages_count");
    const palletsColumn = headers.get("pallets_count");
    const originWarehouseColumn = headers.get("origin_warehouse_id");
    const clientIdColumn = headers.get("client_id");
    const clientWarehouseColumn = headers.get("client_warehouse_id");
    const errors: string[] = [];
    const importedRemitoIds: string[] = [];
    let importedCount = 0;
    let processedCount = 0;
    let client: PoolClient | undefined;
    let transactionStarted = false;

    try {
      client = await pool.connect();
      await client.query("BEGIN");
      transactionStarted = true;

      const tenantResult = await client.query<{ max_monthly_remitos: number }>(
        "SELECT max_monthly_remitos FROM tenants WHERE id = $1 FOR UPDATE",
        [authenticatedUser.tenantId],
      );
      if (tenantResult.rowCount !== 1) {
        throw new Error("No se encontró la empresa asociada al usuario autenticado.");
      }
      const monthlyCountResult = await client.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count
         FROM remitos
         WHERE tenant_id = $1
           AND created_at >= date_trunc('month', CURRENT_DATE)
           AND created_at < date_trunc('month', CURRENT_DATE) + INTERVAL '1 month'`,
        [authenticatedUser.tenantId],
      );
      const monthlyLimit = tenantResult.rows[0].max_monthly_remitos;
      const monthlyCountBeforeImport = Number(monthlyCountResult.rows[0].count);

      for (let rowNumber = 2; rowNumber <= worksheet.rowCount; rowNumber++) {
        const row = worksheet.getRow(rowNumber);
        const remitoNumber = getCellText(row, remitoNumberColumn);
        const clientName = getCellText(row, clientNameColumn);
        const address = getCellText(row, addressColumn);

        if (!remitoNumber && !clientName && !address) {
          continue;
        }
        processedCount++;

        if (
          !remitoNumber ||
          !clientName ||
          !address ||
          remitoNumber.length > 100 ||
          clientName.length > 255 ||
          address.length > 10000
        ) {
          errors.push(`Fila ${rowNumber}: faltan datos obligatorios o exceden el largo permitido.`);
          continue;
        }

        const weight = weightColumn ? getNonNegativeNumber(row, weightColumn) : undefined;
        const volume = volumeColumn
          ? (getNonNegativeNumber(row, volumeColumn) ?? 0)
          : 0;
        const packagesText = packagesColumn ? getCellText(row, packagesColumn) : "";
        const packages = packagesColumn
          ? packagesText
            ? getNonNegativeNumber(row, packagesColumn)
            : 0
          : 0;
        const palletsText = palletsColumn ? getCellText(row, palletsColumn) : "";
        const pallets = palletsColumn
          ? palletsText
            ? getNonNegativeNumber(row, palletsColumn)
            : 0
          : 0;
        if (
          weight === undefined ||
          volume === undefined ||
          packages === undefined ||
          pallets === undefined
        ) {
          errors.push(`Fila ${rowNumber} (${remitoNumber}): peso, volumen, bultos o pallets no válido.`);
          continue;
        }
        if (!Number.isInteger(packages) || !Number.isInteger(pallets)) {
          errors.push(`Fila ${rowNumber} (${remitoNumber}): las cantidades de bultos y pallets deben ser enteros no negativos.`);
          continue;
        }

        const originWarehouseId = originWarehouseColumn
          ? getCellText(row, originWarehouseColumn) || null
          : null;
        const clientId = clientIdColumn ? getCellText(row, clientIdColumn) || null : null;
        const clientWarehouseId = clientWarehouseColumn
          ? getCellText(row, clientWarehouseColumn) || null
          : null;
        const optionalIds = [originWarehouseId, clientId, clientWarehouseId];
        if (optionalIds.some((id) => id !== null && !uuidPattern.test(id))) {
          errors.push(`Fila ${rowNumber} (${remitoNumber}): un UUID de depósito o cliente no es válido.`);
          continue;
        }
        if (clientWarehouseId && !clientId) {
          errors.push(`Fila ${rowNumber} (${remitoNumber}): client_id es obligatorio junto con client_warehouse_id.`);
          continue;
        }

        if (originWarehouseId) {
          const warehouse = await client.query(
            "SELECT 1 FROM tenant_warehouses WHERE id = $1 AND tenant_id = $2",
            [originWarehouseId, authenticatedUser.tenantId],
          );
          if (warehouse.rowCount !== 1) {
            errors.push(`Fila ${rowNumber} (${remitoNumber}): el depósito de origen no pertenece a la empresa.`);
            continue;
          }
        }
        if (clientId) {
          const enterpriseClient = await client.query(
            "SELECT 1 FROM clients WHERE id = $1 AND tenant_id = $2",
            [clientId, authenticatedUser.tenantId],
          );
          if (enterpriseClient.rowCount !== 1) {
            errors.push(`Fila ${rowNumber} (${remitoNumber}): el cliente no pertenece a la empresa.`);
            continue;
          }
        }
        if (clientWarehouseId) {
          const warehouse = await client.query(
            `SELECT 1
             FROM client_warehouses cw
             JOIN clients c ON c.id = cw.client_id
             WHERE cw.id = $1 AND cw.client_id = $2 AND c.tenant_id = $3`,
            [clientWarehouseId, clientId, authenticatedUser.tenantId],
          );
          if (warehouse.rowCount !== 1) {
            errors.push(`Fila ${rowNumber} (${remitoNumber}): la sucursal no pertenece al cliente indicado.`);
            continue;
          }
        }
        const savepoint = `remito_import_row_${rowNumber}`;
        await client.query(`SAVEPOINT ${savepoint}`);
        try {
          const result = await client.query<{ id: string }>(
            `INSERT INTO remitos
              (tenant_id, remito_number, client_name, address, weight_kg, volume_m3,
               packages_count, pallets_count, origin_warehouse_id, client_id, client_warehouse_id, status)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'pendiente')
             RETURNING id`,
            [
              authenticatedUser.tenantId,
              remitoNumber,
              clientName,
              address,
              weight,
              volume,
              packages,
              pallets,
              originWarehouseId,
              clientId,
              clientWarehouseId,
            ],
          );
          await client.query(`RELEASE SAVEPOINT ${savepoint}`);
          importedCount++;
          importedRemitoIds.push(result.rows[0].id);
        } catch {
          await client.query(`ROLLBACK TO SAVEPOINT remito_import_row_${rowNumber}`);
          await client.query(`RELEASE SAVEPOINT remito_import_row_${rowNumber}`);
          errors.push(`Fila ${rowNumber} (${remitoNumber}): no se pudo insertar en la base de datos.`);
        }
      }

      const monthlyCountAfterImport = monthlyCountBeforeImport + importedCount;
      await recordRemitoLimitAlert(
        client,
        authenticatedUser.tenantId,
        monthlyLimit,
        monthlyCountAfterImport,
      );

      await client.query("COMMIT");
      transactionStarted = false;
    } catch (error) {
      if (transactionStarted && client) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          next(rollbackError);
          return;
        }
      }
      throw error;
    } finally {
      client?.release();
    }

    if (importedCount > 0) {
      setImmediate(() => {
        void processPendingRemitoLimitAlerts().catch((error: unknown) => {
          console.error("No se pudieron procesar alertas comerciales pendientes:", error);
        });
      });
    }

    res.status(200).json({
      message: "Proceso de importación finalizado.",
      total_filas_procesadas: processedCount,
      remitos_importados_exitosamente: importedCount,
      remito_ids: importedRemitoIds,
      errores: errors,
    });
  } catch (error) {
    next(error);
  }
};
