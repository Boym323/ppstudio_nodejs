import "dotenv/config";
import { spawn } from "node:child_process";
import { assertTestDatabaseIdentity } from "../src/test/test-database-safety.mjs";

function fail(message) {
  console.error(message);
  process.exit(1);
}

function run(command, args, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "inherit", env });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (signal) reject(new Error(`${command} skončil signálem ${signal}.`));
      else if (code !== 0) reject(new Error(`${command} skončil kódem ${code}.`));
      else resolve();
    });
  });
}

try {
  await assertTestDatabaseIdentity(process.env);
  await run(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "ci:prepare-voucher-fixtures"], {
    ...process.env,
    PPSTUDIO_INTEGRATION_FIXTURES: "1",
  });
  await run(process.execPath, [
    "--experimental-test-module-mocks",
    "--import", "./src/test/register-server-only.mjs",
    "--import", "tsx",
    "--test", "--test-concurrency=1", ...(process.argv.length > 2 ? process.argv.slice(2) : ["src/**/*.integration.test.ts"]),
  ], {
    ...process.env,
    RUN_DB_INTEGRATION_TESTS: "1",
  });
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
