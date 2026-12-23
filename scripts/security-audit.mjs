import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
const audit = spawnSync("npm", ["audit", "--omit=dev", "--audit-level=high", "--json"], {
  encoding: "utf8",
});

if (audit.error) {
  console.error(`Spuštění npm audit selhalo: ${audit.error.message}`);
  process.exit(1);
}

let report;
try {
  report = JSON.parse(audit.stdout);
} catch {
  console.error("npm audit nevrátil platný JSON report.");
  if (audit.stderr) console.error(audit.stderr.trim());
  process.exit(1);
}

if (![0, 1].includes(audit.status) || !report.vulnerabilities) {
  console.error("npm audit selhal mimo běžný výsledek auditu závislostí.");
  if (audit.stderr) console.error(audit.stderr.trim());
  process.exit(1);
}

const allowedDomutilsAdvisories = new Set([
  "ghsa-42h4-gpjh-8xhf",
  "ghsa-qx47-vpjg-465w",
  "ghsa-f3vc-4w2g-4762",
  "ghsa-5pwf-qwq7-cwxj",
  "ghsa-pvqx-4ghw-x6gp",
  "ghsa-67qx-9g9r-35qr",
]);

const expectedNodes = new Map([
  ["domutils", { path: "node_modules/domutils", version: "3.2.2" }],
  ["htmlparser2", { path: "node_modules/htmlparser2", version: "10.1.0", parent: "domutils" }],
  ["html-to-text", { path: "node_modules/html-to-text", version: "10.0.1", parent: "htmlparser2" }],
  ["@react-email/render", { path: "node_modules/@react-email/render", version: "2.3.2", parent: "html-to-text" }],
  ["react-email", { path: "node_modules/react-email", version: "6.11.20", parent: "@react-email/render" }],
]);

function hasExpectedNode(name, vulnerability) {
  const expected = expectedNodes.get(name);
  const locked = lock.packages?.[expected?.path];
  return Boolean(
    expected
      && locked?.version === expected.version
      && vulnerability.nodes?.length === 1
      && vulnerability.nodes[0] === expected.path,
  );
}

function isAllowedDomutilsRoot(vulnerability) {
  if (vulnerability.name !== "domutils" || !hasExpectedNode("domutils", vulnerability)) return false;
  if (!Array.isArray(vulnerability.via) || vulnerability.via.length === 0) return false;

  return vulnerability.via.every((advisory) => {
    if (!advisory || typeof advisory !== "object" || typeof advisory.url !== "string") return false;
    const id = advisory.url.match(/GHSA-[a-z0-9-]+$/i)?.[0]?.toLowerCase();
    return id && allowedDomutilsAdvisories.has(id);
  });
}

const highOrCritical = Object.values(report.vulnerabilities).filter(
  (vulnerability) => vulnerability.severity === "high" || vulnerability.severity === "critical",
);
const allowedPackages = new Set();
const domutils = report.vulnerabilities.domutils;
if (domutils && isAllowedDomutilsRoot({ name: "domutils", ...domutils })) {
  allowedPackages.add("domutils");
  for (const [name, expected] of expectedNodes) {
    if (!expected.parent || !allowedPackages.has(expected.parent)) continue;
    const vulnerability = report.vulnerabilities[name];
    if (!vulnerability || !hasExpectedNode(name, { name, ...vulnerability })) continue;
    if (
      Array.isArray(vulnerability.via)
      && vulnerability.via.length > 0
      && vulnerability.via.every((parent) => parent === expected.parent)
    ) {
      allowedPackages.add(name);
    }
  }
}

const suppressed = highOrCritical.filter((vulnerability) => allowedPackages.has(vulnerability.name));
const blocking = highOrCritical.filter((vulnerability) => !allowedPackages.has(vulnerability.name));

if (suppressed.length > 0) {
  console.warn("SECURITY EXCEPTION: domutils zůstává zranitelné; aplikace nepoužívá převod plainText. Výjimka platí jen pro ověřené verze a závislostní řetězec:");
  for (const name of allowedPackages) {
    const vulnerability = report.vulnerabilities[name];
    if (vulnerability) console.warn(`- ${name}@${expectedNodes.get(name).version}`);
  }
  for (const advisory of domutils.via) console.warn(`- ${advisory.url}`);
}

if (blocking.length > 0) {
  console.error("Nalezeny blokující high/critical zranitelnosti:");
  for (const vulnerability of blocking) {
    console.error(`- ${vulnerability.name}: ${vulnerability.severity}`);
  }
  process.exit(1);
}

console.log(`npm audit: bez nepovolených high/critical nálezů (${suppressed.length} výjimek v řetězci domutils).`);
