#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const root = process.cwd();
const binary = process.env.KNIP || path.join(root, 'tools/audit/node_modules/.bin/knip');
const outputDirectory = process.argv[2] || path.join(root, 'reports/optimization', new Date().toISOString().slice(0, 10));
fs.mkdirSync(outputDirectory, { recursive: true });
const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
for (const mode of ['all', 'production']) {
  const args = ['--config', 'tools/audit/knip.json', '--no-progress', '--reporter', 'json', '--no-exit-code'];
  if (mode === 'production') args.push('--production');
  let result;
  try {
    result = execFileSync(binary, args, { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  } catch (error) {
    if (typeof error.stdout !== 'string' || !error.stdout.trim()) throw error;
    result = error.stdout;
  }
  const raw = JSON.parse(result);
  const report = {
    schemaVersion: 1,
    metadata: {
      sourceCommit: sha,
      measuredAt: new Date().toISOString(),
      tool: 'Knip 6.56.2',
      mode,
      configuration: 'tools/audit/knip.json; explicit Next, scripts, tests, Prisma config, e-mail worker and service-worker entrypoints; dynamic imports and reexports followed by Knip; report-only',
    },
    ...raw,
  };
  fs.writeFileSync(path.join(outputDirectory, `knip-${mode}.json`), JSON.stringify(report, null, 2) + '\n');
}
