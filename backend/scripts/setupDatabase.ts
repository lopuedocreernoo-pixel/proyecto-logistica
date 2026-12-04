import "dotenv/config";
import { readFile } from "node:fs/promises";
import path from "node:path";
import pool from "../src/config/db";
import { applyMigrations } from "../src/services/migrations";

async function main(): Promise<void> {
  const existingSchema = await pool.query<{ initialized: boolean }>(
    `SELECT to_regclass('public.tenants') IS NOT NULL
       OR to_regclass('public.users') IS NOT NULL
       OR to_regclass('public.vehicles') IS NOT NULL
       OR to_regclass('public.remitos') IS NOT NULL
       OR to_regclass('public.routes') IS NOT NULL AS initialized`,
  );
  if (existingSchema.rows[0].initialized) {
    throw new Error(
      "La base ya contiene el esquema principal. Usá npm run db:migrate para actualizarla.",
    );
  }

  const baseline = await readFile(
    path.resolve(__dirname, "../../init.sql"),
    "utf8",
  );
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(baseline);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  await applyMigrations();
  console.log("Esquema inicial y migraciones completados.");
}

main()
  .catch((error: unknown) => {
    console.error("No se pudo preparar la base de datos:", error);
    process.exitCode = 1;
  })
  .finally(async () => pool.end());
