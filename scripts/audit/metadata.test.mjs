import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createOutputDirectory, reportMetadata } from './run-metadata.mjs';

test('dirty or mismatched run state never claims a source commit', () => {
  for (const repositoryState of [
    { headSha: 'head-sha', workingTreeClean: false },
    { headSha: 'head-sha', measuredSha: 'other-sha', workingTreeClean: true },
  ]) {
    const metadata = reportMetadata({ root: '.', tool: 'test', configuration: 'fixture', repositoryState });
    assert.equal(metadata.sourceCode.commitSha, null);
    assert.equal(metadata.auditTools.commitSha, repositoryState.workingTreeClean ? 'head-sha' : null);
    assert.equal(metadata.sourceCode.headSha, 'head-sha');
    assert.equal(metadata.sourceCode.revisionMatchesHead, repositoryState.measuredSha !== 'other-sha');
  }
});

test('clean run identifies the source and audit-tool commit separately from tool versions', () => {
  const metadata = reportMetadata({
    root: '.', tool: 'test', configuration: 'fixture', versions: { sample: '1.2.3' },
    repositoryState: { headSha: 'clean-sha', workingTreeClean: true },
  });
  assert.equal(metadata.sourceCode.commitSha, 'clean-sha');
  assert.equal(metadata.auditTools.commitSha, 'clean-sha');
  assert.deepEqual(metadata.auditTools.versions, { sample: '1.2.3' });
});

test('output directory creation refuses to overwrite an existing run', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ppstudio-audit-test-'));
  try {
    const first = createOutputDirectory(root, 'reports/run');
    fs.writeFileSync(path.join(first, 'result.json'), '{"kept":true}\n');
    assert.throws(() => createOutputDirectory(root, 'reports/run'), { code: 'EEXIST' });
    assert.equal(fs.readFileSync(path.join(first, 'result.json'), 'utf8'), '{"kept":true}\n');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
