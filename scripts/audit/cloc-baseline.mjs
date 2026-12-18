#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { reportMetadata } from './run-metadata.mjs';

const cloc = process.env.CLOC || '/tmp/cloc-2.12.pl';
const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
const generated = /(^|\/)(?:node_modules|\.next|generated|__generated__|dist|build)(\/|$)/;
const auditScaffolding = /^(?:scripts\/audit\/|tools\/audit\/)/;
const textExtensions = /\.(?:[cm]?[jt]sx?|css|scss|less|html?|md|mdx|json|ya?ml|xml|sql|prisma|sh|bash|toml|ini|conf|graphql|gql|svg)$/i;
const selected = tracked.filter((file) => !generated.test(file) && !auditScaffolding.test(file) && textExtensions.test(file));
const raw = execFileSync('perl', [cloc, '--skip-uniqueness', '--by-file', '--json', ...selected], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const parsed = JSON.parse(raw);
const testPath = /(?:^|\/)(?:__tests__|tests?|e2e)(?:\/|$)|(?:\.test|\.spec|\.integration\.test)\.[^/]+$/i;
const isGenerated = (file) => generated.test(file);
function category(file) {
  if (isGenerated(file)) return 'generated';
  if (/^prisma\/migrations\//.test(file)) return 'migrations';
  if (testPath.test(file)) return 'tests';
  if (/^(?:scripts|deploy)\//.test(file)) return 'scripts';
  if (/^(?:docs|\.github)\//.test(file) || /\.mdx?$/.test(file)) return 'documentation';
  if (/^src\//.test(file)) return 'application';
  if (/\.(?:config\.[cm]?[jt]sx?|json|ya?ml|toml|ini)$/.test(file) || /^\.(?:github|husky|vscode)\//.test(file)) return 'configuration';
  return 'other';
}
function sum(entries) {
  const out = { files: 0, physicalLines: 0, code: 0, comment: 0, blank: 0 };
  for (const value of entries) {
    out.files += 1;
    out.code += value.code || 0;
    out.comment += value.comment || 0;
    out.blank += value.blank || 0;
    out.physicalLines += (value.code || 0) + (value.comment || 0) + (value.blank || 0);
  }
  return out;
}
const entries = Object.entries(parsed).filter(([key, value]) => key !== 'header' && key !== 'SUM' && value && typeof value === 'object' && 'code' in value);
const sourceTestSuffix = /(?:\.test|\.spec|\.integration\.test)\.[^.]+$/i;
const testSupport = /^src\/features\/vouchers\/lib\/voucher-(?:pdf-test-renderers|template-test-(?:data|fixtures|registry))\.[^.]+$/;
const srcTypes = tracked.filter((file) => file.startsWith('src/') && /\.(?:ts|tsx)$/.test(file) && !generated.test(file));
const srcProductionComparable = srcTypes.filter((file) => !sourceTestSuffix.test(file) && !file.startsWith('src/test/'));
const srcTestsComparable = srcTypes.filter((file) => sourceTestSuffix.test(file) || testSupport.test(file));
function clocForList(files) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ppstudio-cloc-'));
  const list = path.join(tmp, 'files.txt');
  fs.writeFileSync(list, files.join('\n') + '\n');
  const result = JSON.parse(execFileSync('perl', [cloc, '--skip-uniqueness', '--json', `--list-file=${list}`], { encoding: 'utf8' }));
  fs.rmSync(tmp, { recursive: true, force: true });
  const total = result.SUM;
  return { files: total.nFiles, physicalLines: total.blank + total.comment + total.code, code: total.code, comment: total.comment, blank: total.blank };
}
const groups = {};
for (const [file, value] of entries) {
  const key = category(file);
  (groups[key] ||= []).push(value);
}
const modules = {};
for (const [file, value] of entries) {
  if (!file.startsWith('src/') || testPath.test(file) || isGenerated(file)) continue;
  const parts = file.split('/');
  const key = parts[1] === 'features' ? `src/features/${parts[2]}` : parts.length > 2 ? `src/${parts[1]}` : 'src/root';
  (modules[key] ||= []).push(value);
}
const report = {
  schemaVersion: 1,
  metadata: {
    ...reportMetadata({ root: process.cwd(), tool: `cloc ${parsed.header.cloc_version}`, configuration: 'scripts/audit/cloc-baseline.mjs; --skip-uniqueness --by-file --json; tracked text files selected by the documented extension and exclusion filters', versions: { cloc: parsed.header.cloc_version } }),
  },
  tool: `cloc ${parsed.header.cloc_version}`,
  arguments: ['--skip-uniqueness', '--by-file', '--json'],
  exclusions: ['Untracked files', 'node_modules', '.next', 'generated/__generated__', 'dist/build', 'scripts/audit and tools/audit implementation'],
  physicalLineDefinition: 'blank + comment + code according to cloc language parsers',
  selectedTrackedFiles: selected.length,
  analyzedFiles: entries.length,
  categories: Object.fromEntries(Object.entries(groups).map(([key, value]) => [key, sum(value)])),
  srcTypeScriptComparison: {
    production: clocForList(srcProductionComparable),
    testsAndFourTestSupportModules: clocForList(srcTestsComparable),
    note: 'The four voucher test-support modules overlap with the historical production source selection; test-support selection is reported separately for compatibility with the archived test total.',
  },
  applicationModules: Object.fromEntries(Object.entries(modules).map(([key, value]) => [key, sum(value)]).sort((a, b) => b[1].code - a[1].code)),
};
const destination = process.argv[2];
const output = JSON.stringify(report, null, 2) + '\n';
if (destination) fs.writeFileSync(destination, output);
else process.stdout.write(output);
