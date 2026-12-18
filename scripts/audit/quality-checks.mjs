#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import process from 'node:process';
import { reportMetadata } from './run-metadata.mjs';

const checks = [];
for (const script of ['lint', 'typecheck:ts6', 'typecheck:ts7']) {
  const start = Date.now();
  const result = spawnSync('npm', ['run', script], { encoding: 'utf8', env: process.env, maxBuffer: 32 * 1024 * 1024 });
  const stdout = result.stdout || '';
  const stderr = result.stderr || '';
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  const output = `${stdout}\n${stderr}`;
  const warningSummary = output.match(/✖\s+\d+\s+problems?\s+\(\d+\s+errors?,\s+(\d+)\s+warnings?\)/);
  const record = {
    script,
    status: result.status === 0 ? 'PASS' : 'FAIL',
    durationMs: Date.now() - start,
    eslintWarnings: script === 'lint' ? Number(warningSummary?.[1] || 0) : undefined,
  };
  checks.push(record);
  if (result.status !== 0) break;
}
if (checks.every((check) => check.status === 'PASS')) {
  const start = Date.now();
  const result = spawnSync(process.execPath, ['--test', 'scripts/audit/metadata.test.mjs', 'scripts/audit/ast-baseline.test.mjs'], { encoding: 'utf8', env: process.env, maxBuffer: 32 * 1024 * 1024 });
  process.stdout.write(result.stdout || '');
  process.stderr.write(result.stderr || '');
  checks.push({ script: 'audit-controls', status: result.status === 0 ? 'PASS' : 'FAIL', durationMs: Date.now() - start });
}
const report = {
  schemaVersion: 1,
  metadata: {
    ...reportMetadata({ root: process.cwd(), tool: 'npm and Node.js scripts', configuration: 'npm run lint; npm run typecheck:ts6; npm run typecheck:ts7; node --test scripts/audit/metadata.test.mjs scripts/audit/ast-baseline.test.mjs; no application, database, or browser tests', versions: { node: process.version } }),
  },
  checks,
};
const destination = process.argv[2];
const serialized = JSON.stringify(report, null, 2) + '\n';
if (destination) fs.writeFileSync(destination, serialized);
else process.stdout.write(serialized);
if (checks.length !== 4 || checks.some((check) => check.status !== 'PASS')) process.exitCode = 1;
