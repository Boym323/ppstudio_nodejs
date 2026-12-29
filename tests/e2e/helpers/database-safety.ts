import "dotenv/config";
import { lookup } from "node:dns/promises";

import { prisma } from "@/lib/prisma";
import { isGitHubActionsPostgresServiceDatabase } from "@/test/ci-postgres-service";

type DatabaseIdentity = {
  database: string;
  schema: string;
  serverAddress: string | null;
  serverPort: number | null;
  owner: string;
  currentUser: string;
  canConnect: boolean;
  canCreate: boolean;
  systemIdentifier: string;
};

function isLoopback(hostname: string) {
  return ["localhost", "127.0.0.1", "::1"].includes(normalizeAddress(hostname));
}

function normalizeAddress(value: string) {
  let address = value.trim().toLowerCase().split("/")[0];
  if (address.startsWith("[") && address.endsWith("]")) address = address.slice(1, -1);
  if (address.startsWith("::ffff:")) address = address.slice(7);
  return address;
}

function isApprovedDatabase(database: string, schema: string, target: URL) {
  if (schema !== "public" || process.env.NODE_ENV === "production") return false;
  if (database === "ppstudio" && process.env.CI === "true") {
    return isLoopback(target.hostname) || isGitHubActionsPostgresServiceDatabase(target, {
      CI: process.env.CI,
      GITHUB_ACTIONS: process.env.GITHUB_ACTIONS,
      GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY,
    });
  }
  return database.endsWith("_test") && isLoopback(target.hostname);
}

export async function assertE2eDatabaseIdentity() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("E2E odmítlo DB operaci: DATABASE_URL není nastavené.");

  let target: URL;
  try {
    target = new URL(connectionString);
  } catch {
    throw new Error("E2E odmítlo DB operaci: DATABASE_URL není platná PostgreSQL URL.");
  }

  const expectedDatabase = decodeURIComponent(target.pathname.slice(1));
  const expectedSchema = target.searchParams.get("schema") ?? "public";
  if (target.searchParams.has("host") || target.searchParams.getAll("schema").length > 1
    || !isApprovedDatabase(expectedDatabase, expectedSchema, target)) {
    throw new Error(
      `E2E odmítlo DB operaci pro host=${target.hostname}, database=${expectedDatabase}, schema=${expectedSchema}, NODE_ENV=${process.env.NODE_ENV ?? "(unset)"}.`,
    );
  }

  const [identity] = await prisma.$queryRaw<DatabaseIdentity[]>`
    SELECT current_database() AS database,
      current_schema() AS schema,
      inet_server_addr()::text AS "serverAddress",
      inet_server_port() AS "serverPort",
      current_user AS "currentUser",
      pg_get_userbyid(datdba) AS owner,
      has_database_privilege(current_user, current_database(), 'CONNECT') AS "canConnect",
      has_schema_privilege(current_user, current_schema(), 'CREATE') AS "canCreate",
      (SELECT system_identifier::text FROM pg_control_system()) AS "systemIdentifier"
    FROM pg_database WHERE datname = current_database()
  `;

  const serverAddress = normalizeAddress(identity?.serverAddress ?? "");
  const expectedUser = decodeURIComponent(target.username);
  const expectedAddresses = isLoopback(target.hostname)
    ? null
    : await lookup(target.hostname, { all: true });
  if (!identity
    || !serverAddress
    || identity.serverPort !== Number(target.port || 5432)
    || !(expectedAddresses ? expectedAddresses.some(({ address }) => normalizeAddress(address) === serverAddress) : isLoopback(serverAddress))
    || identity.database !== expectedDatabase
    || identity.schema !== expectedSchema
    || identity.owner !== expectedUser
    || identity.currentUser !== expectedUser
    || !identity.canConnect
    || !identity.canCreate
    || !identity.systemIdentifier) {
    throw new Error(
      `E2E odmítlo DB operaci: cílová a připojená DB se liší (URL=${expectedDatabase}/${expectedSchema}, server=${identity?.database ?? "(unknown)"}/${identity?.schema ?? "(unknown)"}).`,
    );
  }

  return {
    database: identity.database,
    schema: identity.schema,
    serverAddress: identity.serverAddress,
    serverPort: identity.serverPort,
  };
}
