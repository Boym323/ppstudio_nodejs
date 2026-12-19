import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

const reportRoot = path.resolve(".ci-reports/raw");
const summaryPath = path.resolve(".ci-reports/summary.json");

async function readJson(filePath) {
  try {
    return JSON.parse(await readFile(filePath, "utf8"));
  } catch {
    return null;
  }
}

function countKnipFindings(report) {
  if (!Array.isArray(report?.issues)) return null;
  const findingsByType = {};
  for (const issue of report.issues) {
    if (!issue || typeof issue !== "object") continue;
    for (const [type, value] of Object.entries(issue)) {
      if (Array.isArray(value)) findingsByType[type] = (findingsByType[type] ?? 0) + value.length;
    }
  }

  return {
    findingCount: Object.values(findingsByType).reduce((sum, count) => sum + count, 0),
    findingsByType,
    suppressedCount: Array.isArray(report.suppressed) ? report.suppressed.length : 0,
  };
}

function findObject(value, predicate) {
  if (!value || typeof value !== "object") return null;
  if (!Array.isArray(value) && predicate(value)) return value;
  for (const child of Object.values(value)) {
    const found = findObject(child, predicate);
    if (found) return found;
  }
  return null;
}

await mkdir(path.dirname(summaryPath), { recursive: true });
const files = await readdir(reportRoot).catch(() => []);
const clocFiles = files.filter((file) => file.startsWith("cloc-") && file.endsWith(".json"));
const linesByArea = {};

for (const file of clocFiles) {
  const report = await readJson(path.join(reportRoot, file));
  const total = report?.SUM?.code;
  if (Number.isFinite(total)) {
    linesByArea[file.slice(5, -5)] = total;
  }
}

const knip = await readJson(path.join(reportRoot, "knip.json"));
const dependencyCruiser = await readJson(path.join(reportRoot, "dependency-cruiser.json"));
const jscpdFiles = await readdir(path.join(reportRoot, "jscpd"), { recursive: true }).catch(() => []);
let jscpd = null;

for (const file of jscpdFiles.filter((entry) => entry.endsWith(".json"))) {
  const report = await readJson(path.join(reportRoot, "jscpd", file));
  const stats = report?.statistics?.total ?? findObject(report, (value) => Number.isFinite(value.clones) || Number.isFinite(value.duplicatedLines));
  if (stats) {
    jscpd = {
      clones: Number.isFinite(stats.clones) ? stats.clones : null,
      newClones: Number.isFinite(stats.newClones) ? stats.newClones : null,
      duplicatedLines: Number.isFinite(stats.duplicatedLines) ? stats.duplicatedLines : null,
      newDuplicatedLines: Number.isFinite(stats.newDuplicatedLines) ? stats.newDuplicatedLines : null,
      files: Number.isFinite(stats.files) ? stats.files : Number.isFinite(stats.sources) ? stats.sources : null,
    };
    break;
  }
}

const cruiseSummary = dependencyCruiser?.summary ?? {};
const cruiseViolations = Array.isArray(cruiseSummary.violations) ? cruiseSummary.violations.length : null;
const statusText = await readFile(path.join(reportRoot, "status.txt"), "utf8").catch(() => "");
const startedAt = Number(await readFile(path.join(reportRoot, "started-at.txt"), "utf8").catch(() => ""));
const finishedAt = Number(await readFile(path.join(reportRoot, "finished-at.txt"), "utf8").catch(() => ""));
const commandStatus = Object.fromEntries(
  statusText
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [name, code] = line.split("=");
      return [name, Number(code) === 0 ? "ok" : "report-error"];
    }),
);

const summary = {
  generatedAt: new Date().toISOString(),
  informationalOnly: true,
  toolRunSeconds: Number.isFinite(startedAt) && Number.isFinite(finishedAt) ? Math.max(0, finishedAt - startedAt) : null,
  cloc: { codeLinesByArea: linesByArea },
  knip: countKnipFindings(knip),
  jscpd,
  dependencyCruiser: {
    violationCount: cruiseViolations,
    errorCount: Number.isFinite(cruiseSummary.error) ? cruiseSummary.error : null,
    warningCount: Number.isFinite(cruiseSummary.warn) ? cruiseSummary.warn : null,
    dependencies: Number.isFinite(cruiseSummary.totalDependenciesCruised) ? cruiseSummary.totalDependenciesCruised : null,
    modules: Array.isArray(dependencyCruiser?.modules) ? dependencyCruiser.modules.length : null,
  },
  toolStatus: commandStatus,
};

await writeFile(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
