import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { collectExpectedMediaFiles, inspectMediaFiles } from './media-audit-lib';

test('inventář médií zahrnuje voucherové revize a streamuje hash bez mazání', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ppstudio-media-audit-'));
  const files = [
    ['PRIVATE', 'voucher-templates/draft/master.pdf', 'synthetic master'],
    ['PRIVATE', 'voucher-templates/draft/preview.png', 'synthetic preview'],
    ['PRIVATE', 'voucher-templates/history/master.pdf', 'historical master'],
    ['PUBLIC', 'images/current.jpg', 'published media'],
    ['PRIVATE', 'unreferenced/orphan.bin', 'orphan candidate'],
  ] as const;
  try {
    for (const [visibility, storagePath, contents] of files) {
      const absolutePath = path.join(root, visibility, ...storagePath.split('/'));
      await mkdir(path.dirname(absolutePath), { recursive: true });
      await writeFile(absolutePath, contents);
    }
    const expected = collectExpectedMediaFiles({
      assets: [{ id: 'media-synthetic', visibility: 'PUBLIC', storagePath: 'images/current.jpg', optimizedStoragePath: null, thumbnailStoragePath: null }],
      voucherTemplates: [
        { id: 'draft-synthetic', masterStoragePath: 'voucher-templates/draft/master.pdf', previewStoragePath: 'voucher-templates/draft/preview.png' },
        { id: 'published-synthetic', masterStoragePath: 'voucher-templates/history/master.pdf', previewStoragePath: null },
        { id: 'missing-synthetic', masterStoragePath: 'voucher-templates/missing/master.pdf', previewStoragePath: null },
      ],
    });
    let readChunks = 0;
    const report = await inspectMediaFiles({
      expected,
      files: files.map(([visibility, storagePath]) => ({ visibility, storagePath })),
      fileExists: async (visibility, storagePath) => {
        try { await access(path.join(root, visibility, ...storagePath.split('/'))); return true; }
        catch { return false; }
      },
      openReadStream: (visibility, storagePath) => ({
        async *[Symbol.asyncIterator]() {
          for await (const chunk of createReadStream(path.join(root, visibility, ...storagePath.split('/')))) {
            readChunks += 1;
            yield chunk;
          }
        },
      }),
    });

    assert.deepEqual(report.missing.map(({ storagePath }) => storagePath), ['voucher-templates/missing/master.pdf']);
    assert.deepEqual(report.orphanCandidates.map(({ storagePath }) => storagePath), ['unreferenced/orphan.bin']);
    assert.ok(readChunks >= files.length);
    assert.equal(await access(path.join(root, 'PRIVATE/voucher-templates/draft/master.pdf')).then(() => true), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
