import { spawnSync } from "node:child_process";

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

const highOrCritical = Object.values(report.vulnerabilities).filter(
  (vulnerability) => vulnerability.severity === "high" || vulnerability.severity === "critical",
);
if (highOrCritical.length > 0) {
  console.error("Nalezeny blokující high/critical zranitelnosti:");
  for (const vulnerability of highOrCritical) {
    console.error(`- ${vulnerability.name}: ${vulnerability.severity}`);
  }
  process.exit(1);
}

console.log("npm audit: bez high/critical nálezů.");
