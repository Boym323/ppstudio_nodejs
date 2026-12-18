#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const root = process.cwd();
const binary = process.env.JSCPD || path.join(root, 'tools/audit/node_modules/.bin/jscpd');
const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
const sourceExtension = /\.(?:ts|tsx)$/i;
const testSuffix = /(?:\.test|\.spec|\.integration\.test)\.[^.]+$/i;
const testSupport = /^src\/features\/vouchers\/lib\/voucher-(?:pdf-test-renderers|template-test-(?:data|fixtures|registry))\.[^.]+$/;
const generated = /(?:^|\/)(?:node_modules|\.next|generated|__generated__)(?:\/|$)/;
const production = tracked.filter((file) => file.startsWith('src/') && sourceExtension.test(file) && !testSuffix.test(file) && !generated.test(file) && !file.startsWith('src/test/'));
const tests = tracked.filter((file) => sourceExtension.test(file) && !generated.test(file) && ((file.startsWith('tests/')) || (file.startsWith('src/') && (testSuffix.test(file) || testSupport.test(file)))));

function run(name, files) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `ppstudio-jscpd-${name}-`));
  const args = [
    ...files,
    '--format', 'typescript,tsx',
    '--min-tokens', '60',
    '--min-lines', '8',
    '--mode', 'weak',
    '--reporters', 'json',
    '--output', tmp,
    '--report-name', name,
    '--no-colors',
  ];
  execFileSync(binary, args, { cwd: root, stdio: 'ignore', maxBuffer: 8 * 1024 * 1024 });
  const raw = JSON.parse(fs.readFileSync(path.join(tmp, `${name}.json`), 'utf8'));
  const stats = raw.statistics.total;
  const duplicates = raw.duplicates.map((item) => ({
    firstFile: item.firstFile.name,
    firstRange: { start: item.firstFile.start, end: item.firstFile.end },
    secondFile: item.secondFile.name,
    secondRange: { start: item.secondFile.start, end: item.secondFile.end },
    lines: item.lines,
    tokens: item.tokens,
    type: item.kind,
  }));
  fs.rmSync(tmp, { recursive: true, force: true });
  return {
    configuration: { minTokens: 60, minLines: 8, mode: 'weak', formats: ['typescript', 'tsx'], ignored: ['untracked files', 'node_modules', '.next', 'generated/__generated__'] },
    inputFileCount: files.length,
    sourceFiles: stats.sources,
    clones: stats.clones,
    duplicateLines: stats.duplicatedLines,
    scannedLines: stats.lines,
    percentage: stats.percentage,
    duplicates,
  };
}

const output = {
  schemaVersion: 1,
  metadata: {
    sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    measuredAt: new Date().toISOString(),
    tool: 'jscpd 5.4.4',
    configuration: 'scripts/audit/jscpd-baseline.mjs; weak mode; 60 tokens; 8 lines; production and test file lists are built from git ls-files',
  },
  production: run('production', production),
  tests: run('tests', tests),
};
const destination = process.argv[2];
const serialized = JSON.stringify(output, null, 2) + '\n';
if (destination) fs.writeFileSync(destination, serialized);
else process.stdout.write(serialized);
