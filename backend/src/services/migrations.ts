import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import pool from "../config/db";

const migrationDirectory = path.resolve(__dirname, "../../migrations");
const migrationLockKey = "trackflow-schema-migrations";

export async function applyMigrations(): Promise<void> {
  const migrationNames = (await readdir(migrationDirectory))
    .filter((name) => /^\d{3}_[\w-]+\.sql$/.test(name))
    .sort();
  const client = await pool.connect();
  let lockAcquired = false;

  try {
    await client.query("SELECT pg_advisory_lock(hashtext($1)::bigint)", [
      migrationLockKey,
    ]);
    lockAcquired = true;

    for (const migrationName of migrationNames) {
      const migrationSql = await readFile(
        path.join(migrationDirectory, migrationName),
        "utf8",
      );
      await client.query("BEGIN");
      try {
        await client.query(migrationSql);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`No se pudo aplicar ${migrationName}.`, {
          cause: error,
        });
      }
      console.log(`Migración aplicada: ${migrationName}`);
    }
  } finally {
    try {
      if (lockAcquired) {
        await client.query("SELECT pg_advisory_unlock(hashtext($1)::bigint)", [
          migrationLockKey,
        ]);
      }
    } finally {
      client.release();
    }
  }
}
