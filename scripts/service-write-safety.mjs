/** @typedef {Readonly<Record<string, string | undefined>>} ServiceWriteEnvironment */
import { lookup } from "node:dns/promises";

const normalizeAddress = (address) => address.replace(/^\[|\]$/g, "").replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i, "$1");

/** @param {ServiceWriteEnvironment} env
 * @param {string | null | undefined} confirmation */
export function requireServiceWriteTarget(env, confirmation) {
  if (env.NODE_ENV === "production" || !env.DATABASE_URL) throw new Error("Servisní zápis je povolen pouze mimo produkční runtime.");
  const target = new URL(env.DATABASE_URL);
  const database = decodeURIComponent(target.pathname.slice(1));
  const username = decodeURIComponent(target.username);
  const schema = target.searchParams.get("schema") ?? "public";
  const localTest = ["localhost", "127.0.0.1", "[::1]"].includes(target.hostname)
    && /^[a-z0-9_]+_test$/.test(database) && !/(^|_)(prod|production)(_|$)/.test(database);
  const dev = database === "ppstudio_dev" && username === "ppstudio_dev";
  const identity = `${target.hostname}:${target.port || "5432"}/${database}/${schema}`;
  if (!["postgresql:", "postgres:"].includes(target.protocol) || !username
    || schema !== "public" || target.hash || target.searchParams.getAll("schema").length > 1
    || [...target.searchParams.keys()].some((key) => key !== "schema") || !(dev || localTest)) {
    throw new Error("Nepovolený cíl servisního zápisu; použijte izolovanou testovací DB nebo DEV účet.");
  }
  if (confirmation !== identity) throw new Error(`Servisní zápis vyžaduje přesné --confirm-target ${identity}`);
  return { database, schema, username };
}

/** @param {ServiceWriteEnvironment} env
 * @param {string | null | undefined} confirmation */
export async function assertServiceWriteTarget(env, confirmation) {
  const expected = requireServiceWriteTarget(env, confirmation);
  const { Client } = await import("pg");
  const client = new Client({ connectionString: env.DATABASE_URL, connectionTimeoutMillis: 5000, query_timeout: 5000 });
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
    if (!actual
      || actual.database !== expected.database
      || actual.schema !== expected.schema
      || actual.username !== expected.username
      || actual.session_username !== expected.username
      || !actual.server_address
      || !resolvedAddresses.has(peerAddress)
      || actual.server_port !== Number(target.port || 5432)) {
      throw new Error("Připojená databáze neodpovídá potvrzenému cíli.");
    }
  } finally { await client.end(); }
}
