#!/usr/bin/env node
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import process from 'node:process';

const input = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const edges = input.modules.flatMap((module) => (module.dependencies || []).map((dependency) => ({ from: module.source, ...dependency })));
const typeOnly = edges.filter((edge) => edge.dependencyTypes?.includes('type-only'));
const runtime = edges.filter((edge) => !edge.dependencyTypes?.includes('type-only'));
const violations = input.summary.violations || [];
const cycleByKey = new Map();
for (const item of violations.filter((item) => item.type === 'cycle')) {
  const nodes = item.cycle || [];
  const names = nodes.map((node) => node.name);
  const key = [...names].sort().join('|');
  if (!cycleByKey.has(key)) {
    cycleByKey.set(key, {
      severity: item.rule?.severity,
      kind: nodes.some((node) => node.dependencyTypes?.includes('type-only')) ? 'type-only' : 'runtime',
      cycle: names,
      edgeDependencyTypes: nodes.map((node) => node.dependencyTypes),
    });
  }
}
const cycles = [...cycleByKey.values()];
const unresolved = violations.filter((item) => item.rule?.name === 'unresolved-import').map((item) => ({ from: item.from, to: item.unresolvedTo }));
const countTypes = (items) => {
  const counts = {};
  for (const edge of items) for (const type of edge.dependencyTypes || []) counts[type] = (counts[type] || 0) + 1;
  return counts;
};
const output = {
  schemaVersion: 1,
  metadata: {
    sourceCommit: process.env.AUDIT_SOURCE_SHA || execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    measuredAt: new Date().toISOString(),
    tool: 'dependency-cruiser 18.9.1',
    configuration: 'tools/audit/dependency-cruiser.cjs; tsconfig aliases; package exports enabled; node_modules not traversed; tsPreCompilationDeps enabled',
  },
  modules: input.modules.length,
  edges: { total: edges.length, runtime: runtime.length, typeOnly: typeOnly.length, runtimeDependencyTypes: countTypes(runtime), typeOnlyDependencyTypes: countTypes(typeOnly) },
  cycles: { runtime: cycles.filter((cycle) => cycle.kind === 'runtime'), typeOnly: cycles.filter((cycle) => cycle.kind === 'type-only') },
  unresolvedImports: unresolved,
};
const destination = process.argv[3];
const serialized = JSON.stringify(output, null, 2) + '\n';
if (destination) fs.writeFileSync(destination, serialized);
else process.stdout.write(serialized);
