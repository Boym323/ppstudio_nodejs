import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export function captureRepositoryState(root) {
  const headSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const status = execFileSync('git', ['status', '--porcelain=v1', '--untracked-files=normal'], { cwd: root, encoding: 'utf8' });
  return { headSha, workingTreeClean: status.length === 0 };
}

export function reportMetadata({ root, tool, configuration, versions = {}, repositoryState }) {
  const state = repositoryState || {
    headSha: process.env.AUDIT_HEAD_SHA,
    measuredSha: process.env.AUDIT_SOURCE_SHA || process.env.AUDIT_HEAD_SHA,
    workingTreeClean: process.env.AUDIT_TREE_CLEAN === 'true',
  };
  const resolvedState = state.headSha ? state : captureRepositoryState(root);
  if (!resolvedState.headSha) throw new Error('Chybí SHA HEAD pro auditní metadata.');
  const measuredSha = resolvedState.measuredSha || resolvedState.headSha;
  const revisionMatchesHead = measuredSha === resolvedState.headSha;
  const sourceCommitSha = resolvedState.workingTreeClean && revisionMatchesHead ? resolvedState.headSha : null;
  const auditToolsCommitSha = resolvedState.workingTreeClean ? resolvedState.headSha : null;
  return {
    sourceCode: { headSha: resolvedState.headSha, measuredSha, commitSha: sourceCommitSha, workingTreeClean: resolvedState.workingTreeClean, revisionMatchesHead },
    auditTools: { headSha: resolvedState.headSha, commitSha: auditToolsCommitSha, workingTreeClean: resolvedState.workingTreeClean, versions },
    measuredAt: new Date().toISOString(),
    tool,
    configuration,
  };
}

export function createOutputDirectory(root, requestedPath, now = new Date()) {
  const relativePath = requestedPath || path.join('reports/optimization', now.toISOString().replace(/:/g, '-').replace(/\.\d{3}Z$/, 'Z'));
  const destination = path.resolve(root, relativePath);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  // mkdir without recursive is atomic and refuses to reuse any existing run directory.
  fs.mkdirSync(destination);
  return destination;
}
