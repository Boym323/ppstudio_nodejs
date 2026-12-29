import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const nvmrc = readFileSync(new URL("../.nvmrc", import.meta.url), "utf8");
const lines = nvmrc.split(/\r?\n/);
if (lines.at(-1) === "") lines.pop();
if (lines.length !== 1 || !/^26\.\d+\.\d+$/.test(lines[0])) {
  throw new Error(".nvmrc musí obsahovat právě jednu přesnou verzi Node.js 26 ve tvaru 26.x.y.");
}
if (process.versions.node !== lines[0]) {
  throw new Error(`Aktuální proces Node.js ${process.versions.node} neodpovídá přesné verzi ${lines[0]} z .nvmrc.`);
}

const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
if (packageJson.engines?.node !== "^26.0.0") {
  throw new Error('package.json musí povolovat pouze řadu Node.js 26 přes engines.node = "^26.0.0".');
}
const packageLock = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"));
if (packageLock.packages?.[""]?.engines?.node !== packageJson.engines.node) {
  throw new Error("package-lock.json a package.json musí deklarovat stejný rozsah Node.js.");
}

const workflowDir = fileURLToPath(new URL("../.github/workflows/", import.meta.url));
const workflowFiles = readdirSync(workflowDir).filter((file) => file.endsWith(".yml") || file.endsWith(".yaml"));
const setupNodeWorkflows = workflowFiles
  .map((file) => ({ file, text: readFileSync(join(workflowDir, file), "utf8") }))
  .filter(({ text }) => text.includes("actions/setup-node@"));
for (const { file, text } of setupNodeWorkflows) {
  const setupNodeCount = text.match(/^[ \t]+(?:-[ \t]+)?uses:[ \t]*actions\/setup-node@/gm)?.length ?? 0;
  const versionFileCount = text.match(/^\s+node-version-file:\s*\.nvmrc\s*$/gm)?.length ?? 0;
  if (setupNodeCount !== versionFileCount) {
    throw new Error(`${file} musí každé actions/setup-node předat node-version-file: .nvmrc.`);
  }
  if (/^\s+node-version:/m.test(text)) {
    throw new Error(`${file} obsahuje duplicitní deklaraci Node.js místo autoritativního .nvmrc.`);
  }
}

if (setupNodeWorkflows.length === 0) {
  throw new Error("Nebyly nalezeny workflow s actions/setup-node.");
}

console.log(`Runtime konzistence: Node.js ${lines[0]} z .nvmrc, engines 26.x, ${setupNodeWorkflows.length} workflow.`);
