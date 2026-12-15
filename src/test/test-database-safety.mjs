/** @typedef {Readonly<Record<string, string | undefined>>} TestEnvironment */
import { lookup } from "node:dns/promises";

const isLoopback = (hostname) => ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
const normalizeAddress = (address) => address.replace(/^\[|\]$/g, "").replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i, "$1");
/** @param {TestEnvironment} env */
const isProjectCi = (env) => env.CI === "true"
  && env.GITHUB_ACTIONS === "true"
  && env.GITHUB_REPOSITORY === "Boym323/ppstudio_nodejs";

/**
 * Izolovaná testovací DB není DEV kopie produkce. Bez výslovně
 * povoleného cíle se nesmí vytvořit ani testovací fixture.
 * @param {TestEnvironment} env
 */
export function requireSafeTestDatabase(env) {
  if (env.NODE_ENV === "production" || !env.DATABASE_URL) {
    throw new Error("DB testy vyžadují izolovanou testovací databázi mimo produkční runtime.");
  }
  let target;
  let database;
  let username;
  try {
    target = new URL(env.DATABASE_URL);
    database = decodeURIComponent(target.pathname.slice(1));
    username = decodeURIComponent(target.username);
  } catch {
    throw new Error("DB testy: neplatná DATABASE_URL.");
  }
  const schema = target.searchParams.get("schema") ?? "public";
  const ci = isProjectCi(env)
    && (isLoopback(target.hostname) || target.hostname === "postgres")
    && target.port === "5432" && username === "postgres" && database === "ppstudio";
  const local = isLoopback(target.hostname) && /^[a-z0-9_]+_test$/.test(database)
    && !/(^|_)(prod|production)(_|$)/.test(database);
  if (!["postgresql:", "postgres:"].includes(target.protocol)
    || !username || target.hash || schema !== "public"
    || target.searchParams.getAll("schema").length > 1
    || [...target.searchParams.keys()].some((key) => key !== "schema")
    || !(ci || local)) {
    throw new Error("DB testy odmítly nepovolený cíl; vyžadují lokální *_test nebo izolovanou službu tohoto GitHub CI a schéma public.");
  }
  return { database, schema, username };
}

/** @param {TestEnvironment} env */
export function requireSafeTestTransport(env) {
  // Jediná výjimka pro existující CI regresi s mockovaným SMTP.
  const fakeCi = isProjectCi(env) && env.EMAIL_TRANSPORT === "smtp"
    && env.SMTP_HOST === "smtp.invalid" && env.SMTP_USER === "fake-user"
    && env.SMTP_PASSWORD === "fake-password" && env.SMTP_FROM_EMAIL === "test@example.com";
  if (env.EMAIL_DELIVERY_MODE !== undefined && env.EMAIL_DELIVERY_MODE !== "log" && !fakeCi) {
    throw new Error("DB testy odmítly skutečný e-mailový transport.");
  }
}

/** @param {TestEnvironment} env */
export async function assertTestDatabaseIdentity(env) {
  const expected = requireSafeTestDatabase(env);
  requireSafeTestTransport(env);
  const { Client } = await import("pg");
  const client = new Client({
    connectionString: env.DATABASE_URL,
    connectionTimeoutMillis: 5000,
    query_timeout: 5000,
  });
  const target = new URL(env.DATABASE_URL);
  const resolvedAddresses = new Set((await lookup(target.hostname, { all: true })).map(({ address }) => normalizeAddress(address)));
  try {
    await client.connect();
    const result = await client.query(`
      SELECT current_database() AS database,
        current_schema() AS schema,
        current_user AS username,
        session_user AS session_username,
        inet_server_addr()::text AS server_address,
        inet_server_port() AS server_port
    `);
    const actual = result.rows[0];
    const peerAddress = normalizeAddress(client.connection.stream.remoteAddress ?? "");
    const expectedPort = Number(target.port || 5432);
    if (!actual
      || actual.database !== expected.database
      || actual.schema !== expected.schema
      || actual.username !== expected.username
      || actual.session_username !== expected.username
      || !actual.server_address
      || !resolvedAddresses.has(peerAddress)
      || actual.server_port !== expectedPort) {
      throw new Error("Identita DB testů neodpovídá povolenému cíli.");
    }
  } finally {
    await client.end();
  }
}
