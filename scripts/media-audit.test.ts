import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { collectExpectedMediaFiles, inspectMediaFiles } from './media-audit-lib';

test('inventář médií zahrnuje voucherové revize a streamuje hash bez mazání', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ppstudio-media-audit-'));
  const previousStorageRoot = process.env.MEDIA_STORAGE_ROOT;
  Object.assign(process.env, {
    MEDIA_STORAGE_ROOT: root,
    NEXT_PUBLIC_APP_NAME: 'PP Studio',
    NEXT_PUBLIC_APP_URL: 'https://example.com',
    DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/ppstudio?schema=public',
    ADMIN_SESSION_SECRET: 'synthetic-only-secret-value-with-32-chars',
    ADMIN_OWNER_EMAIL: 'owner@example.com',
    ADMIN_OWNER_PASSWORD: 'synthetic-owner-password',
    EMAIL_DELIVERY_MODE: 'log',
  });
  const files = [
    ['PRIVATE', 'voucher-templates/2026/draft/master.pdf', 'synthetic master'],
    ['PRIVATE', 'voucher-templates/2026/draft/preview.png', 'synthetic preview'],
    ['PRIVATE', 'voucher-templates/2025/history/master.pdf', 'historical master'],
    ['PUBLIC', 'images/2026/08/current.jpg', 'published media'],
    ['PRIVATE', 'unreferenced/2026/08/orphan.bin', 'orphan candidate'],
  ] as const;
  try {
    const [{ localMediaStorage }, { resolveMediaAbsolutePath }] = await Promise.all([
      import('@/lib/media/local-media-storage'),
      import('@/lib/media/media-path'),
    ]);
    for (const [visibility, storagePath, contents] of files) {
      const absolutePath = path.join(root, visibility.toLowerCase(), ...storagePath.split('/'));
      await mkdir(path.dirname(absolutePath), { recursive: true });
      await writeFile(absolutePath, contents);
    }
    const expected = collectExpectedMediaFiles({
      assets: [{ id: 'media-synthetic', visibility: 'PUBLIC', storagePath: 'images/2026/08/current.jpg', optimizedStoragePath: null, thumbnailStoragePath: null }],
      voucherTemplates: [
        { id: 'draft-synthetic', masterStoragePath: 'voucher-templates/2026/draft/master.pdf', previewStoragePath: 'voucher-templates/2026/draft/preview.png' },
        { id: 'published-synthetic', masterStoragePath: 'voucher-templates/2025/history/master.pdf', previewStoragePath: null },
        { id: 'missing-synthetic', masterStoragePath: 'voucher-templates/2026/missing/master.pdf', previewStoragePath: null },
      ],
    });
    let readChunks = 0;
    const storedFiles = await localMediaStorage.listFiles();
    const report = await inspectMediaFiles({
      expected,
      files: storedFiles,
      fileExists: (visibility, storagePath) => localMediaStorage.fileExists(visibility, storagePath),
      openReadStream: (visibility, storagePath) => ({
        async *[Symbol.asyncIterator]() {
          for await (const chunk of createReadStream(resolveMediaAbsolutePath(visibility, storagePath))) {
            readChunks += 1;
            yield chunk;
          }
        },
      }),
    });

    assert.deepEqual(report.missing.map(({ storagePath }) => storagePath), ['voucher-templates/2026/missing/master.pdf']);
    assert.deepEqual(report.orphanCandidates.map(({ storagePath }) => storagePath), ['unreferenced/2026/08/orphan.bin']);
    assert.ok(readChunks >= files.length);
    assert.equal(await access(path.join(root, 'private/voucher-templates/2026/draft/master.pdf')).then(() => true), true);
  } finally {
    await rm(root, { recursive: true, force: true });
    if (previousStorageRoot === undefined) delete process.env.MEDIA_STORAGE_ROOT;
    else process.env.MEDIA_STORAGE_ROOT = previousStorageRoot;
  }
});
