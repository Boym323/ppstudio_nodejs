#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import process from 'node:process';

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
const report = {
  schemaVersion: 1,
  metadata: {
    sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    measuredAt: new Date().toISOString(),
    configuration: 'npm run lint; npm run typecheck:ts6; npm run typecheck:ts7; no test or database commands',
  },
  checks,
};
const destination = process.argv[2];
const serialized = JSON.stringify(report, null, 2) + '\n';
if (destination) fs.writeFileSync(destination, serialized);
else process.stdout.write(serialized);
if (checks.length !== 3 || checks.some((check) => check.status !== 'PASS')) process.exitCode = 1;
