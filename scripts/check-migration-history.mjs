import "dotenv/config";
import { Client } from "pg";
import { pathToFileURL } from "node:url";

export function classifyMigrationHistory(rolledBackMigrations, successfulMigrations) {
  const resolved = [];
  const unresolved = [];

  for (const migration of rolledBackMigrations) {
    const hasLaterSuccess = successfulMigrations.some((successful) =>
      successful.migration_name === migration.migration_name
      && new Date(successful.finished_at) > new Date(migration.rolled_back_at));
    (hasLaterSuccess ? resolved : unresolved).push(migration);
  }

  return { resolved, unresolved };
}

function withUtcPostgresTimezone(connectionString) {
  const url = new URL(connectionString);
  const options = url.searchParams.get("options")?.trim();
  url.searchParams.set("options", `${options ? `${options} ` : ""}-c timezone=UTC`);
  return url.toString();
}

function exitWithError(message, details) {
  console.error(message);

  if (details) {
    console.error(details);
  }

  process.exit(1);
}

async function main() {
  if (!process.env.DATABASE_URL) {
    exitWithError("DATABASE_URL není nastavené. Nelze ověřit historii migrací.");
  }

  const client = new Client({
    connectionString: withUtcPostgresTimezone(process.env.DATABASE_URL),
  });

  await client.connect();

  try {
    const openMigrations = await client.query(
      `SELECT migration_name, started_at
       FROM "_prisma_migrations"
       WHERE finished_at IS NULL
         AND rolled_back_at IS NULL
       ORDER BY started_at ASC`,
    );

    if (openMigrations.rowCount && openMigrations.rowCount > 0) {
      const lines = openMigrations.rows
        .map((row) => `- ${row.migration_name} (started_at: ${row.started_at.toISOString()})`)
        .join("\n");

      exitWithError(
        "V _prisma_migrations jsou otevřené (failed/incomplete) migrace. Nejprve je srovnej přes `prisma migrate resolve`.",
        lines,
      );
    }

    const [rolledBackMigrations, successfulMigrations] = await Promise.all([
      client.query(
        `SELECT migration_name, started_at, rolled_back_at
       FROM "_prisma_migrations"
       WHERE rolled_back_at IS NOT NULL
       ORDER BY started_at ASC`,
      ),
      client.query(
        `SELECT migration_name, finished_at
         FROM "_prisma_migrations"
         WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`,
      ),
    ]);

    const { resolved, unresolved } = classifyMigrationHistory(
      rolledBackMigrations.rows,
      successfulMigrations.rows,
    );
    if (resolved.length > 0) {
      console.log(`Informace: ${resolved.length} rollbacknutých migrací má následný úspěšný záznam stejného názvu.`);
    }
    if (unresolved.length > 0) {
      console.warn("Pozor: rollbacknuté migrace bez následného úspěšného dokončení:");
      for (const row of unresolved) {
        console.warn(`- ${row.migration_name} (started_at: ${row.started_at.toISOString()})`);
      }
    }

    console.log("Migration history check: OK");
  } finally {
    await client.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    exitWithError("Migration history check selhal.", error instanceof Error ? error.stack : String(error));
  });
}
