import "dotenv/config";
import pool from "../src/config/db";
import { applyMigrations } from "../src/services/migrations";

async function main(): Promise<void> {
  await applyMigrations();
  console.log("Migraciones completadas.");
}

main()
  .catch((error: unknown) => {
    console.error("No se pudieron aplicar las migraciones:", error);
    process.exitCode = 1;
  })
  .finally(async () => pool.end());
