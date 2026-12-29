import { createHash, randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import dotenv from "dotenv";
import pg from "pg";
import { assertConnectedE2eDatabase, effectiveMemoryBytes, isLoopbackAddress, parseSafeDatabaseUrl } from "./e2e-safety.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { Client } = pg;
const require = createRequire(import.meta.url);
dotenv.config({ path: path.join(root, ".env.e2e.local"), override: true, quiet: true });

const args = process.argv.slice(2).flatMap((arg) => {
  const equals = arg.startsWith("--") ? arg.indexOf("=") : -1;
  return equals > 0 ? [arg.slice(0, equals), arg.slice(equals + 1)] : [arg];
});
const take = (name, fallback) => {
  const index = args.indexOf(name);
  return index < 0 ? fallback : args[index + 1];
};
const has = (name) => args.includes(name);
const cleanBuild = has("--clean-build");
const freshEnvironment = has("--fresh-env");
const requestedInstances = Number(take("--instances", process.env.PPSTUDIO_E2E_INSTANCES ?? "1"));
const smoke = has("--smoke");
const project = take("--project", "");
const file = take("--file", "");
const grep = take("--grep", "");
const repeatEach = take("--repeat-each", "");
const allowedArgs = new Set(["--clean-build", "--fresh-env", "--smoke", "--instances", "--project", "--file", "--grep", "--repeat-each"]);
for (let i = 0; i < args.length; i += 1) {
  if (!allowedArgs.has(args[i])) throw new Error("Neznámý argument lokálního E2E runneru.");
  if (["--instances", "--project", "--file", "--grep", "--repeat-each"].includes(args[i])) i += 1;
}
if (!Number.isInteger(requestedInstances) || requestedInstances < 1 || requestedInstances > 4) {
  throw new Error("Počet instancí musí být celé číslo 1 až 4.");
}
if ((file || grep || project) && requestedInstances !== 1) {
  throw new Error("Cílený běh používá jednu izolovanou instanci; nepředávej --instances.");
}

const baseTarget = parseSafeDatabaseUrl(process.env.PPSTUDIO_E2E_DATABASE_URL, "PPSTUDIO_E2E_DATABASE_URL");
const shadowTarget = parseSafeDatabaseUrl(process.env.PPSTUDIO_E2E_SHADOW_DATABASE_URL, "PPSTUDIO_E2E_SHADOW_DATABASE_URL");
if (!process.env.PPSTUDIO_E2E_ADMIN_URL) throw new Error("PPSTUDIO_E2E_ADMIN_URL není nastaveno; runner nevytváří DB přes implicitní připojení.");
let adminUrl;
try { adminUrl = new URL(process.env.PPSTUDIO_E2E_ADMIN_URL); } catch { throw new Error("PPSTUDIO_E2E_ADMIN_URL není platná URL."); }
if (!["postgres:", "postgresql:"].includes(adminUrl.protocol) || !isLoopbackAddress(adminUrl.hostname) || adminUrl.pathname !== "/postgres" || !adminUrl.port || !adminUrl.username || !adminUrl.password || adminUrl.searchParams.has("host") || adminUrl.searchParams.getAll("schema").length > 1) {
  throw new Error("PPSTUDIO_E2E_ADMIN_URL smí mířit pouze na lokální maintenance DB postgres.");
}
// Prázdná hodnota zabrání i opětovnému načtení hesla přes dotenv v potomcích.
process.env.PPSTUDIO_E2E_ADMIN_URL = "";
const runId = `${new Date().toISOString().replaceAll(/[-:.TZ]/g, "").slice(0, 14)}-${randomBytes(3).toString("hex")}`;
const rootOutput = path.join(root, ".e2e-local", runId);
const dbPrefix = freshEnvironment ? `ppstudio_e2e_${runId.replaceAll("-", "").toLowerCase()}` : "ppstudio_e2e";

function withDb(raw, database) {
  const url = new URL(raw);
  url.pathname = `/${database}`;
  return url.toString();
}

function run(command, commandArgs, env, label) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, { cwd: root, env, stdio: "ignore" });
    child.once("error", () => reject(new E2ESafeError(`${label} se nepodařilo spustit.`)));
    child.once("close", (code, signal) => code === 0 ? resolve() : reject(new E2ESafeError(`${label} selhal (code=${code ?? "null"}, signal=${signal ?? "none"}).`)));
  });
}

function readCounterFile(filename) {
  return fs.readFile(filename, "utf8").catch(() => "");
}

function readMetrics() {
  return Promise.all([
    readCounterFile("/sys/fs/cgroup/cpu.stat"),
    readCounterFile("/sys/fs/cgroup/memory.current"),
    readCounterFile("/sys/fs/cgroup/memory.swap.current"),
    readCounterFile("/sys/fs/cgroup/io.stat"),
    readCounterFile("/proc/pressure/cpu"),
    readCounterFile("/proc/pressure/io"),
  ]).then(([cpu, memory, swap, io, cpuPressure, ioPressure]) => {
    const cpuUsage = Number(cpu.match(/^usage_usec (\d+)/m)?.[1] ?? 0);
    const ioBytes = io.split("\n").reduce((total, line) => total + Number(line.match(/(?:rbytes|wbytes)=(\d+)/g)?.reduce((sum, item) => sum + Number(item.split("=")[1]), 0) ?? 0), 0);
    return { cpuUsage, memoryBytes: Number(memory) || 0, swapBytes: Number(swap) || 0, ioBytes, cpuPressure, ioPressure };
  });
}

function startResourceMonitor() {
  const startedAt = Date.now();
  let previous;
  let peakMemory = 0;
  let peakSwap = 0;
  let peakCpuPercent = 0;
  let timer;
  let stopped = false;
  let loopPromise;
  const sample = async () => {
    const current = await readMetrics();
    const sampledAt = Date.now();
    peakMemory = Math.max(peakMemory, current.memoryBytes);
    peakSwap = Math.max(peakSwap, current.swapBytes);
    if (previous) {
      const elapsedMs = sampledAt - previous.at;
      const cores = (await import("node:os")).availableParallelism();
      peakCpuPercent = Math.max(peakCpuPercent, ((current.cpuUsage - previous.value.cpuUsage) / 1000 / elapsedMs / cores) * 100);
    }
    previous = { at: sampledAt, value: current };
    return current;
  };
  const initial = sample();
  const schedule = () => {
    if (stopped) return;
    timer = setTimeout(async () => {
      loopPromise = sample();
      await loopPromise;
      schedule();
    }, 1000);
    timer.unref();
  };
  void initial.then(schedule);
  return async () => {
    stopped = true;
    clearTimeout(timer);
    const final = await initial;
    if (loopPromise) await loopPromise;
    const end = await sample();
    return {
      durationSeconds: (Date.now() - startedAt) / 1000,
      peakMemoryMiB: Math.round(peakMemory / 1024 ** 2),
      peakSwapMiB: Math.round(peakSwap / 1024 ** 2),
      peakCpuPercentOfAvailable: Math.round(peakCpuPercent),
      cgroupIoReadWriteMiB: Math.round((end.ioBytes - final.ioBytes) / 1024 ** 2),
      cpuPressureAtEnd: end.cpuPressure.trim(),
      ioPressureAtEnd: end.ioPressure.trim(),
    };
  };
}

function runtimeEnv(index, total, dir) {
  const database = `${dbPrefix}_${index + 1}_test`;
  const shadow = `${dbPrefix}_${index + 1}_shadow_test`;
  const port = Number(process.env.PPSTUDIO_E2E_PORT_BASE ?? "3210") + index;
  const baseURL = `http://127.0.0.1:${port}`;
  return {
    ...process.env,
    // Runner už načetl .env.e2e.local. Potomci mají dostat pouze připravené prostředí.
    DOTENV_CONFIG_PATH: "/dev/null",
    NODE_ENV: "test",
    CI: process.env.CI ?? "false",
    DATABASE_URL: withDb(baseTarget.url, database),
    SHADOW_DATABASE_URL: withDb(shadowTarget.url, shadow),
    PLAYWRIGHT_PORT: String(port),
    PLAYWRIGHT_BASE_URL: baseURL,
    PLAYWRIGHT_REUSE_EXISTING_SERVER: "0",
    NEXT_PUBLIC_PPSTUDIO_E2E_ANALYTICS_STUB: "true",
    PLAYWRIGHT_INSTANCE_DIR: dir,
    PLAYWRIGHT_REPORT_DIR: path.join(dir, "playwright-report"),
    PLAYWRIGHT_OUTPUT_DIR: path.join(dir, "test-results"),
    PPSTUDIO_NEXT_DIST_DIR: index === 0 ? ".next-e2e" : `.next-e2e-${index + 1}`,
    MEDIA_STORAGE_ROOT: path.join(root, ".e2e-local", "storage", dbPrefix, String(index + 1)),
    SITE_SETTINGS_SNAPSHOT_PATH: path.join(dir, "site-settings-snapshot.json"),
    NEXT_PUBLIC_APP_URL: baseURL,
    NEXT_PUBLIC_SITE_URL: baseURL,
    PUSHOVER_ENABLED: "false",
    EMAIL_DELIVERY_MODE: "log",
    NEXT_TELEMETRY_DISABLED: "1",
    ADMIN_SESSION_SECRET: "local-e2e-only-secret-value-at-least-32-characters",
    ADMIN_OWNER_EMAIL: "owner@example.test",
    ADMIN_OWNER_PASSWORD: "e2e-owner-only-password",
    ADMIN_STAFF_EMAIL: "staff@example.test",
    ADMIN_STAFF_PASSWORD: "e2e-staff-only-password",
    RATE_LIMIT_REQUIRE_TRUSTED_CLIENT_IP: "false",
    VOUCHER_PUBLIC_DOMAIN: "example.test",
    NEXT_PUBLIC_GOOGLE_ADS_ENABLED: "false",
    NEXT_PUBLIC_CLARITY_ENABLED: "false",
    NEXT_PUBLIC_WEB_VITALS_ENABLED: "false",
    SMTP_HOST: "127.0.0.1",
    SMTP_PORT: "1",
    NEXT_PUBLIC_MATOMO_ENABLED: "true",
    NEXT_PUBLIC_MATOMO_URL: "https://matomo.example.test/",
    NEXT_PUBLIC_MATOMO_SITE_ID: "1",
    NEXT_PUBLIC_META_PIXEL_ENABLED: "true",
    NEXT_PUBLIC_META_PIXEL_ID: "123456789",
    PPSTUDIO_E2E_INSTANCE: String(index + 1),
    PPSTUDIO_E2E_INSTANCE_COUNT: String(total),
  };
}

async function sourceFingerprint(env) {
  const listed = await new Promise((resolve, reject) => {
    const child = spawn("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { cwd: root, stdio: ["ignore", "pipe", "ignore"] });
    const chunks = [];
    child.stdout.on("data", (part) => chunks.push(part));
    child.once("error", reject);
    child.once("close", (code) => code === 0 ? resolve(Buffer.concat(chunks).toString("utf8").split("\0").filter(Boolean).sort()) : reject(new Error("git ls-files selhal.")));
  });
  const hash = createHash("sha256");
  const buildInputs = listed.filter((relative) => relative.startsWith("src/") || relative.startsWith("public/")
    || relative === "prisma/schema.prisma" || relative === "prisma.config.ts"
    || /^(package\.json|package-lock\.json|next\.config\.[^/]+|tsconfig[^/]*\.json|postcss\.config\.[^/]+|tailwind\.config\.[^/]+|next-env\.d\.ts)$/.test(relative));
  for (const relative of buildInputs) {
    const absolute = path.join(root, relative);
    try { hash.update(relative).update(await fs.readFile(absolute)); } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  for (const relative of [".env", ".env.local", ".env.production", ".env.production.local", ".env.e2e.local"]) {
    try { hash.update(relative).update(await fs.readFile(path.join(root, relative))); } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  const buildEnvKeys = [
    "ADMIN_OWNER_EMAIL", "ADMIN_OWNER_PASSWORD", "ADMIN_SESSION_SECRET", "ADMIN_STAFF_EMAIL", "ADMIN_STAFF_PASSWORD",
    "CI", "DATABASE_URL", "NEXT_DEPLOYMENT_ID", "DEPLOYMENT_VERSION", "EMAIL_DELIVERY_MODE", "EMAIL_TRANSPORT", "GIT_HASH", "NODE_ENV",
    "NEXT_PUBLIC_APP_NAME", "NEXT_PUBLIC_APP_URL", "NEXT_PUBLIC_CLARITY_ENABLED", "NEXT_PUBLIC_CLARITY_PROJECT_ID",
    "NEXT_PUBLIC_GOOGLE_ADS_ENABLED", "NEXT_PUBLIC_GOOGLE_ADS_ID", "NEXT_PUBLIC_MATOMO_ENABLED", "NEXT_PUBLIC_MATOMO_SITE_ID",
    "NEXT_PUBLIC_MATOMO_URL", "NEXT_PUBLIC_META_PIXEL_ENABLED", "NEXT_PUBLIC_META_PIXEL_ID", "NEXT_PUBLIC_PPSTUDIO_E2E_ANALYTICS_STUB",
    "NEXT_PUBLIC_SITE_DOMAIN", "NEXT_PUBLIC_SITE_URL", "NEXT_PUBLIC_WEB_VITALS_ENABLED", "PUSHOVER_ENABLED",
    "RATE_LIMIT_REQUIRE_TRUSTED_CLIENT_IP", "SHADOW_DATABASE_URL", "VOUCHER_PUBLIC_DOMAIN",
  ];
  const stableEnv = Object.fromEntries(buildEnvKeys.map((key) => [key, env[key] ?? null]));
  hash.update(process.version).update(JSON.stringify(stableEnv));
  return hash.digest("hex");
}

async function ensureDatabases(count) {
  const adminClient = new Client({ connectionString: adminUrl.toString(), connectionTimeoutMillis: 2500 });
  await adminClient.connect();
  try {
    const adminIdentity = await readDatabaseIdentity(adminClient);
    if (adminIdentity.database !== "postgres" || !isLoopbackAddress(adminIdentity.address) || Number(adminIdentity.port) !== Number(adminUrl.port)) {
      throw new Error("E2E admin připojení nedopadlo na očekávanou lokální maintenance DB; tvorba databází odmítnuta.");
    }
    const [baseSystemIdentifier, shadowSystemIdentifier] = await Promise.all([
      assertPostgresInstanceAt(baseTarget, "E2E kontrola hlavní instance"),
      assertPostgresInstanceAt(shadowTarget, "E2E kontrola shadow instance"),
    ]);
    if (baseSystemIdentifier !== shadowSystemIdentifier || baseSystemIdentifier !== adminIdentity.systemIdentifier) {
      throw new Error("E2E administrátorské, aplikační a shadow připojení míří na rozdílné PostgreSQL instance; migrace odmítnuty.");
    }
    const { rows } = await adminClient.query("SELECT datname FROM pg_database");
    const existing = new Set(rows.map(({ datname }) => datname));
    for (let index = 0; index < count; index += 1) {
      for (const [name, configured] of [[`${dbPrefix}_${index + 1}_test`, baseTarget], [`${dbPrefix}_${index + 1}_shadow_test`, shadowTarget]]) {
        if (!existing.has(name)) await adminClient.query(`CREATE DATABASE "${name}" OWNER "${configured.username.replaceAll('"', '""')}"`);
        const owner = await adminClient.query("SELECT pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname = $1", [name]);
        if (owner.rows[0]?.owner !== configured.username) throw new Error(`E2E DB ${name} již existuje pod jiným vlastníkem; odmítám použít.`);
      }
    }
    return adminIdentity.systemIdentifier;
  } finally { await adminClient.end(); }
}

async function assertPostgresInstanceAt(configured, label) {
  const probeUrl = new URL(adminUrl);
  probeUrl.host = configured.url.host;
  probeUrl.pathname = "/postgres";
  const client = new Client({ connectionString: probeUrl.toString(), connectionTimeoutMillis: 2500 });
  try {
    await client.connect();
    const actual = await readDatabaseIdentity(client);
    if (actual.database !== "postgres" || !isLoopbackAddress(actual.address)
      || Number(actual.port) !== configured.port || !actual.systemIdentifier) {
      throw new Error(`${label}: PostgreSQL instance neodpovídá povolenému loopback cíli; operace odmítnuta.`);
    }
    return actual.systemIdentifier;
  } finally { await client.end().catch(() => {}); }
}

async function readDatabaseIdentity(client) {
  const { rows } = await client.query(`SELECT current_database() AS database,
    current_user AS "currentUser",
    inet_server_addr()::text AS address,
    inet_server_port() AS port,
    (SELECT system_identifier::text FROM pg_control_system()) AS "systemIdentifier",
    pg_get_userbyid(datdba) AS owner,
    has_database_privilege(current_user, current_database(), 'CONNECT') AS "canConnect",
    has_schema_privilege(current_user, current_schema(), 'CREATE') AS "canCreate"
    FROM pg_database WHERE datname = current_database()`);
  if (!rows[0]) throw new Error("E2E nemohlo ověřit identitu PostgreSQL databáze; operace odmítnuta.");
  return rows[0];
}

async function assertDatabaseTarget(connectionString, configured, expectedDatabase, label, expectedSystemIdentifier) {
  const client = new Client({ connectionString, connectionTimeoutMillis: 2500 });
  try {
    await client.connect();
    const actual = await readDatabaseIdentity(client);
    assertConnectedE2eDatabase({ configured, actual: { ...actual, serverAddress: actual.address, serverPort: actual.port }, expectedDatabase, label, expectedSystemIdentifier, expectedOwner: configured.username });
    return actual;
  } finally { await client.end().catch(() => {}); }
}

async function assertPortAvailable(port) {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  }).finally(() => new Promise((resolve) => server.close(resolve)));
}

class E2ESafeError extends Error {}

async function assertPlaywrightBrowsers() {
  const playwrightVersion = require("playwright/package.json").version;
  const testVersion = require("@playwright/test/package.json").version;
  if (playwrightVersion !== testVersion) throw new E2ESafeError("Verze balíčků playwright a @playwright/test se liší.");
  const { chromium, webkit } = await import("playwright");
  const engines = smoke || project === "chromium" || project === "mobile-chrome" ? [chromium]
    : project === "mobile-safari" ? [webkit] : [chromium, webkit];
  for (const engine of engines) {
    const executable = engine.executablePath();
    try { await fs.access(executable); } catch { throw new E2ESafeError(engine === chromium ? "Chybí prohlížeč Chromium pro Playwright." : "Chybí prohlížeč WebKit pro Playwright."); }
  }
}

async function main() {
  const resourceMonitor = startResourceMonitor();
  const physical = (await import("node:os")).totalmem();
  const cgroupMax = await readCounterFile("/sys/fs/cgroup/memory.max");
  const cgroupV1Limit = await readCounterFile("/sys/fs/cgroup/memory/memory.limit_in_bytes");
  const cpuQuota = await fs.readFile("/sys/fs/cgroup/cpu.max", "utf8").catch(() => "max 100000");
  const memBytes = effectiveMemoryBytes({ physicalBytes: physical, cgroupMax, cgroupV1Limit });
  const quota = cpuQuota.trim().split(/\s+/).map(Number);
  const cpuCount = quota[0] > 0 && quota[1] > 0 ? quota[0] / quota[1] : (await import("node:os")).availableParallelism();
  const safeInstanceLimit = Math.min(4, Math.max(1, Math.floor(cpuCount)), Math.max(1, Math.floor(memBytes / (4 * 1024 ** 3))));
  if (requestedInstances > safeInstanceLimit) throw new E2ESafeError(`Bezpečný limit DEV LXC je ${safeInstanceLimit} instance/instancí (${cpuCount} CPU, ${Math.round(memBytes / 1024 ** 3)} GiB RAM bez swapu); ${requestedInstances} odmítnuto.`);
  await assertPlaywrightBrowsers();
  for (let index = 0; index < requestedInstances; index += 1) {
    await assertPortAvailable(Number(process.env.PPSTUDIO_E2E_PORT_BASE ?? "3210") + index);
  }
  if (freshEnvironment) console.info(`Nové izolované DB budou vytvořeny pod prefixem ${dbPrefix}; existující DB se nemažou.`);
  const expectedSystemIdentifier = await ensureDatabases(requestedInstances);
  for (let index = 0; index < requestedInstances; index += 1) {
    await assertDatabaseTarget(withDb(baseTarget.url, `${dbPrefix}_${index + 1}_test`), baseTarget, `${dbPrefix}_${index + 1}_test`, "E2E migrace", expectedSystemIdentifier);
    await assertDatabaseTarget(withDb(shadowTarget.url, `${dbPrefix}_${index + 1}_shadow_test`), shadowTarget, `${dbPrefix}_${index + 1}_shadow_test`, "E2E shadow DB", expectedSystemIdentifier);
  }

  const dirs = Array.from({ length: requestedInstances }, (_, index) => path.join(rootOutput, `instance-${index + 1}`));
  for (const dir of dirs) await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const envs = dirs.map((dir, index) => runtimeEnv(index, requestedInstances, dir));
  const prismaGenerateStarted = Date.now();
  await run("npm", ["run", "db:generate"], envs[0], "Generování Prisma klienta");
  const stages = { prismaGenerateSeconds: (Date.now() - prismaGenerateStarted) / 1000, migrationsSeconds: [], voucherFixturesSeconds: [], buildSeconds: 0, instanceSeconds: [] };
  const prepStart = Date.now();
  for (let index = 0; index < requestedInstances; index += 1) {
    const env = envs[index];
    await assertDatabaseTarget(env.DATABASE_URL, baseTarget, `${dbPrefix}_${index + 1}_test`, `E2E migrace DB ${index + 1}`, expectedSystemIdentifier);
    await assertDatabaseTarget(env.SHADOW_DATABASE_URL, shadowTarget, `${dbPrefix}_${index + 1}_shadow_test`, `E2E shadow DB ${index + 1}`, expectedSystemIdentifier);
    const migrationStart = Date.now();
    await run("npx", ["prisma", "migrate", "deploy"], env, `Migrace DB ${index + 1}`);
    stages.migrationsSeconds.push((Date.now() - migrationStart) / 1000);
    const fixtureStart = Date.now();
    await run("npm", ["run", "ci:prepare-voucher-fixtures"], { ...env, NODE_ENV: "test", PPSTUDIO_INTEGRATION_FIXTURES: "1" }, `Voucher fixtures DB ${index + 1}`);
    stages.voucherFixturesSeconds.push((Date.now() - fixtureStart) / 1000);
  }
  stages.databaseAndFixturesSeconds = (Date.now() - prepStart) / 1000;

  for (let index = 0; index < requestedInstances; index += 1) {
    const env = envs[index];
    const buildEnv = { ...env, NODE_ENV: "production" };
    const buildDir = path.join(root, env.PPSTUDIO_NEXT_DIST_DIR);
    const buildKey = await sourceFingerprint(buildEnv);
    const keyFile = path.join(buildDir, ".ppstudio-e2e-build-key");
    if (cleanBuild) await fs.rm(buildDir, { recursive: true, force: true });
    if ((await readCounterFile(keyFile)).trim() === buildKey) {
      console.info(`Build instance ${index + 1}: použit z cache.`);
      continue;
    }
    await fs.rm(keyFile, { force: true });
    const started = Date.now();
    await run("npm", ["run", "build"], buildEnv, `E2E build ${index + 1}`);
    const seconds = (Date.now() - started) / 1000;
    stages.buildSeconds += seconds;
    await fs.writeFile(keyFile, `${buildKey}\n`, { mode: 0o600 });
    console.info(`Build instance ${index + 1}: ${seconds.toFixed(1)} s (nový)`);
  }

  const instanceStarts = [];
  const results = await Promise.allSettled(envs.map(async (env, index) => {
    const cli = ["playwright", "test", "--fully-parallel", "--shard", `${index + 1}/${requestedInstances}`];
    if (smoke) cli.push(
      "tests/e2e/site-smoke.spec.ts",
      "tests/e2e/booking-flows.spec.ts",
      "tests/e2e/voucher-flows.spec.ts",
      "--project=chromium",
      "--grep",
      "veřejný návštěvník otevře všechny|mobilní navigace zůstane|technické veřejné routy|veřejné chybové stránky|nepřihlášený uživatel je|owner otevře hlavní sekce backoffice|KPI filtr odmítá|provozní KPI zachovají|role salon otevře|veřejný návštěvník vytvoří čekající rezervaci|owner vytvoří hodnotový voucher",
    );
    if (project) cli.push(`--project=${project}`);
    if (file) cli.push(file);
    if (grep) cli.push("--grep", grep);
    if (repeatEach) cli.push("--repeat-each", repeatEach);
    const started = Date.now();
    instanceStarts[index] = started;
    try {
      await run("npx", cli, env, `Playwright instance ${index + 1}`);
    } finally {
      stages.instanceSeconds[index] = (Date.now() - started) / 1000;
    }
    const elapsed = stages.instanceSeconds[index];
    console.info(`Instance ${index + 1}: ${elapsed.toFixed(1)} s`);
  }));
  const failures = results.filter((result) => result.status === "rejected");
  const totals = { passed: 0, failed: 0, skipped: 0, flaky: 0 };
  const incompleteReports = [];
  for (const dir of dirs) {
    try {
      const report = JSON.parse(await fs.readFile(path.join(dir, "results.json"), "utf8"));
      if (!["expected", "unexpected", "skipped", "flaky", "duration"].every((key) => Number.isFinite(report.stats?.[key]))) {
        throw new Error("Neplatné statistiky Playwrightu.");
      }
      totals.passed += report.stats?.expected ?? 0;
      totals.failed += (report.stats?.unexpected ?? 0) + (report.stats?.interrupted ?? 0);
      totals.skipped += report.stats?.skipped ?? 0;
      totals.flaky += report.stats?.flaky ?? 0;
      const marker = JSON.parse(await fs.readFile(path.join(dir, "global-setup-started.json"), "utf8"));
      if (!Number.isFinite(marker.timestamp)) throw new Error("Chybí čas spuštění.");
      const instanceIndex = dirs.indexOf(dir);
      const elapsed = stages.instanceSeconds[instanceIndex] ?? 0;
      stages.serverStartupSeconds ??= [];
      stages.serverStartupSeconds[instanceIndex] = Math.max(0, (marker.timestamp - instanceStarts[instanceIndex]) / 1000);
      stages.testDurationSeconds ??= [];
      stages.testDurationSeconds[instanceIndex] = (report.stats?.duration ?? 0) / 1000;
      stages.reportGenerationEstimateSeconds ??= [];
      stages.reportGenerationEstimateSeconds[instanceIndex] = Math.max(0, elapsed - stages.serverStartupSeconds[instanceIndex] - stages.testDurationSeconds[instanceIndex]);
    } catch {
      incompleteReports.push(path.basename(dir));
    }
  }
  if (incompleteReports.length) console.warn(`Neúplné statistiky E2E: ${incompleteReports.join(", ")}.`);
  const resourceMetrics = await resourceMonitor();
  await fs.writeFile(path.join(rootOutput, "run-summary.json"), `${JSON.stringify({ runId, requestedInstances, incompleteReports, totals, stages, resourceMetrics, failedInstances: failures.length }, null, 2)}\n`, { mode: 0o600 });
  console.info(`Testy: ${totals.passed} PASS, ${totals.failed} FAIL, ${totals.skipped} SKIP, ${totals.flaky} flaky. CPU peak ${resourceMetrics.peakCpuPercentOfAvailable}%, RAM peak ${resourceMetrics.peakMemoryMiB} MiB, swap ${resourceMetrics.peakSwapMiB} MiB, I/O ${resourceMetrics.cgroupIoReadWriteMiB} MiB.`);
  console.info(`Detaily: ${rootOutput}.`);
  if (failures.length) {
    const messages = failures.map(({ reason }) => reason instanceof E2ESafeError ? reason.message : "Instance Playwrightu selhala.");
    throw new E2ESafeError(messages.join("\n"));
  }
}

// Linux abstract sockets are released by the kernel even after an abrupt exit.
const lock = createServer((socket) => socket.destroy());
async function runExclusive() {
  await new Promise((resolve, reject) => {
    lock.once("error", (error) => reject(error.code === "EADDRINUSE"
      ? new E2ESafeError("Jiný lokální E2E běh již používá sdílené databáze a buildy.")
      : error));
    lock.listen("\0ppstudio-e2e-local", resolve);
  });
  try { await main(); } finally { lock.close(); }
}

runExclusive().catch((error) => {
  console.error(error instanceof E2ESafeError
    ? error.message
    : "Lokální E2E běh selhal. Podrobnosti mohou obsahovat citlivé údaje a nebyly vypsány.");
  process.exitCode = 1;
});
