const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

export function parseSafeDatabaseUrl(raw, label) {
  if (typeof raw !== "string" || raw.trim() === "") throw new Error(`${label} není nastaveno.`);
  let url;
  try { url = new URL(raw); } catch { throw new Error(`${label} není platná PostgreSQL URL.`); }
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) {
    throw new Error(`${label} smí mířit pouze na loopback PostgreSQL.`);
  }
  if (!url.username || !url.password || !url.port || url.searchParams.getAll("schema").length > 1
    || (url.searchParams.get("schema") ?? "public") !== "public" || url.searchParams.has("host")) {
    throw new Error(`${label} obsahuje nejednoznačné nebo neplatné připojení.`);
  }
  let database;
  try { database = decodeURIComponent(url.pathname.slice(1)); } catch { throw new Error(`${label} obsahuje neplatný název DB.`); }
  if (!database || database.includes("/") || !database.endsWith("_test")) {
    throw new Error(`${label} odmítnuto: povolena je pouze DB s názvem končícím _test.`);
  }
  return { url, database, hostname: url.hostname.toLowerCase(), port: Number(url.port) };
}

export function assertConnectedE2eDatabase({ configured, actual, expectedDatabase, label }) {
  const serverAddress = actual.serverAddress?.split("/")[0];
  if (!configured || actual.database !== expectedDatabase || !expectedDatabase.endsWith("_test")
    || !LOOPBACK_HOSTS.has(configured.hostname) || Number(actual.serverPort) !== configured.port
    || !serverAddress || !LOOPBACK_HOSTS.has(serverAddress.toLowerCase())) {
    throw new Error(`${label}: skutečný PostgreSQL cíl neodpovídá očekávanému izolovanému loopback E2E připojení; operace odmítnuta.`);
  }
}

export function effectiveMemoryBytes({ physicalBytes, cgroupMax, cgroupV1Limit }) {
  const physical = Number(physicalBytes);
  if (!Number.isFinite(physical) || physical <= 0) throw new Error("Nelze určit dostupnou fyzickou paměť.");
  const rawLimit = cgroupMax?.trim() || cgroupV1Limit?.trim();
  if (!rawLimit || rawLimit === "max") return physical;
  const limit = Number(rawLimit);
  if (!Number.isFinite(limit) || limit <= 0 || limit >= 2 ** 60) return physical;
  return Math.min(physical, limit);
}
