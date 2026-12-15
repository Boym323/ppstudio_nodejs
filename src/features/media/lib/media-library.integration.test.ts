import 'dotenv/config';

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';

process.env.DATABASE_URL ??= 'postgresql://postgres:postgres@localhost:5432/ppstudio?schema=public';
process.env.NEXT_PUBLIC_APP_URL ??= 'https://example.com';
process.env.ADMIN_SESSION_SECRET ??= 'test-secret-value-with-at-least-32-chars';
process.env.ADMIN_OWNER_EMAIL ??= 'owner@example.com';
process.env.EMAIL_DELIVERY_MODE ??= 'log';

const dbTest = process.env.RUN_DB_INTEGRATION_TESTS === '1' ? test : test.skip;

dbTest('použitý asset nelze smazat a neúspěšný replace zachová původní ID', async () => {
  const storageRoot = await mkdtemp(join(tmpdir(), 'ppstudio-media-library-'));
  process.env.MEDIA_STORAGE_ROOT = storageRoot;
  const [{ prisma }, { ensureSiteSettings }, { createMedia, deleteMedia, replaceMediaAsset }] = await Promise.all([
    import('@/lib/prisma'),
    import('@/lib/site-settings'),
    import('./media-library'),
  ]);
  const settings = await ensureSiteSettings();
  const onePixelPng = await sharp({ create: { width: 1, height: 1, channels: 3, background: '#ffffff' } }).png().toBuffer();
  const asset = await createMedia({
    file: new File([onePixelPng], 'asset.png', { type: 'image/png' }),
  });

  try {
    await prisma.siteSettings.update({
      where: { id: settings.id },
      data: { voucherPdfLogoMediaId: asset.id },
    });
    await assert.rejects(() => deleteMedia(asset.id), { message: 'MEDIA_ASSET_IN_USE' });
    assert.ok(await prisma.mediaAsset.findUnique({ where: { id: asset.id } }));

    await assert.rejects(() => replaceMediaAsset(asset.id, {
      file: new File([Buffer.from('neplatný soubor')], 'asset.txt', { type: 'text/plain' }),
    }), { message: 'MEDIA_FILE_TYPE_UNSUPPORTED' });
    const afterFailedReplace = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: asset.id } });
    assert.equal(afterFailedReplace.id, asset.id);
    assert.equal(afterFailedReplace.storagePath, asset.storagePath);

    const replacementPng = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#000000' } }).png().toBuffer();
    const replaced = await replaceMediaAsset(asset.id, {
      file: new File([replacementPng], 'replacement.png', { type: 'image/png' }),
    });
    assert.equal(replaced.id, asset.id);
    assert.notEqual(replaced.storagePath, asset.storagePath);
    assert.equal((await prisma.siteSettings.findUniqueOrThrow({ where: { id: settings.id } })).voucherPdfLogoMediaId, asset.id);
  } finally {
    await prisma.siteSettings.update({ where: { id: settings.id }, data: { voucherPdfLogoMediaId: null } });
    await prisma.mediaAsset.deleteMany({ where: { id: asset.id } });
    await rm(storageRoot, { recursive: true, force: true });
  }
});

dbTest('souběžná změna publikace a metadat přežije přípravu náhrady média', async () => {
  const storageRoot = await mkdtemp(join(tmpdir(), 'ppstudio-media-replace-race-'));
  process.env.MEDIA_STORAGE_ROOT = storageRoot;
  const [{ prisma }, { localMediaStorage }, { createMedia, replaceMediaAsset, updateMedia }] = await Promise.all([
    import('@/lib/prisma'),
    import('@/lib/media/local-media-storage'),
    import('./media-library'),
  ]);
  const image = (size: number, color: string) => sharp({ create: { width: size, height: size, channels: 3, background: color } }).png().toBuffer();
  const originalBytes = await image(2, '#ffffff');
  const asset = await createMedia({ file: new File([originalBytes], 'original.png', { type: 'image/png' }), title: 'Původní', altText: 'Původní popis', isPublished: true });
  const originalWrite = localMediaStorage.writeFile;
  let releasePreparation!: () => void;
  let markPreparationStarted!: () => void;
  const preparationStarted = new Promise<void>((resolve) => { markPreparationStarted = resolve; });
  const resumePreparation = new Promise<void>((resolve) => { releasePreparation = resolve; });
  localMediaStorage.writeFile = async (file) => { markPreparationStarted(); await resumePreparation; await originalWrite(file); };

  try {
    const replacementBytes = await image(4, '#000000');
    const replacement = replaceMediaAsset(asset.id, { file: new File([replacementBytes], 'replacement.png', { type: 'image/png' }) });
    await preparationStarted;
    await updateMedia(asset.id, { title: 'Aktuální titulek', altText: 'Aktuální popis', isPublished: false });
    releasePreparation();
    const result = await replacement;
    const stored = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: asset.id } });

    assert.equal(result.id, asset.id);
    assert.equal(stored.title, 'Aktuální titulek');
    assert.equal(stored.altText, 'Aktuální popis');
    assert.equal(stored.isPublished, false);
    assert.notEqual(stored.storagePath, asset.storagePath);
    assert.equal(await localMediaStorage.fileExists(stored.visibility, stored.storagePath), true);
    assert.equal(await localMediaStorage.fileExists(asset.visibility, asset.storagePath), false);
  } finally {
    releasePreparation();
    localMediaStorage.writeFile = originalWrite;
    await prisma.mediaAsset.deleteMany({ where: { id: asset.id } });
    await rm(storageRoot, { recursive: true, force: true });
  }
});

dbTest('nadlimitní obrázek je odmítnut před zápisem souboru nebo DB záznamu', async () => {
  const storageRoot = await mkdtemp(join(tmpdir(), 'ppstudio-media-upload-limit-'));
  process.env.MEDIA_STORAGE_ROOT = storageRoot;
  const [{ prisma }, { localMediaStorage }, { createMedia }] = await Promise.all([
    import('@/lib/prisma'),
    import('@/lib/media/local-media-storage'),
    import('./media-library'),
  ]);
  const bytes = await sharp({ create: { width: 12_001, height: 1, channels: 3, background: '#ffffff' } }).png().toBuffer();
  const before = await prisma.mediaAsset.count();

  try {
    await assert.rejects(() => createMedia({ file: new File([bytes], 'too-wide.png', { type: 'image/png' }) }), { message: 'MEDIA_IMAGE_DIMENSIONS_TOO_LARGE' });
    assert.equal(await prisma.mediaAsset.count(), before);
    assert.deepEqual(await localMediaStorage.listFiles(), []);
  } finally {
    await rm(storageRoot, { recursive: true, force: true });
  }
});

dbTest('dvě souběžné náhrady ponechají pouze aktivní sadu souborů', async () => {
  const storageRoot = await mkdtemp(join(tmpdir(), 'ppstudio-media-double-replace-'));
  process.env.MEDIA_STORAGE_ROOT = storageRoot;
  const [{ prisma }, { localMediaStorage }, { createMedia, replaceMediaAsset }] = await Promise.all([
    import('@/lib/prisma'),
    import('@/lib/media/local-media-storage'),
    import('./media-library'),
  ]);
  const image = (size: number, color: string) => sharp({ create: { width: size, height: size, channels: 3, background: color } }).png().toBuffer();
  const original = await createMedia({ file: new File([await image(2, '#ffffff')], 'original.png', { type: 'image/png' }) });
  const originalWrite = localMediaStorage.writeFile;
  let started = 0;
  let release!: () => void;
  let signalStarted!: () => void;
  const allStarted = new Promise<void>((resolve) => { signalStarted = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  localMediaStorage.writeFile = async (file) => { started += 1; if (started === 2) signalStarted(); await gate; await originalWrite(file); };

  try {
    const replacements = Promise.all([
      replaceMediaAsset(original.id, { file: new File([await image(3, '#cc0000')], 'first.png', { type: 'image/png' }) }),
      replaceMediaAsset(original.id, { file: new File([await image(4, '#0000cc')], 'second.png', { type: 'image/png' }) }),
    ]);
    await allStarted;
    release();
    const results = await replacements;
    const stored = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: original.id } });
    const activePaths = [stored.storagePath, stored.optimizedStoragePath, stored.thumbnailStoragePath].filter((value): value is string => Boolean(value));

    assert.deepEqual(results.map(({ id }) => id), [original.id, original.id]);
    assert.equal(activePaths.length, 3);
    for (const storagePath of activePaths) assert.equal(await localMediaStorage.fileExists(stored.visibility, storagePath), true);
    assert.equal((await localMediaStorage.listFiles()).length, 3);
  } finally {
    release();
    localMediaStorage.writeFile = originalWrite;
    await prisma.mediaAsset.deleteMany({ where: { id: original.id } });
    await rm(storageRoot, { recursive: true, force: true });
  }
});

dbTest('smazání vyhraje nad čekající náhradou a staged soubory se uklidí', async () => {
  const storageRoot = await mkdtemp(join(tmpdir(), 'ppstudio-media-replace-delete-'));
  process.env.MEDIA_STORAGE_ROOT = storageRoot;
  const [{ prisma }, { localMediaStorage }, { createMedia, deleteMedia, replaceMediaAsset }] = await Promise.all([
    import('@/lib/prisma'),
    import('@/lib/media/local-media-storage'),
    import('./media-library'),
  ]);
  const original = await createMedia({ file: new File([await sharp({ create: { width: 2, height: 2, channels: 3, background: '#ffffff' } }).png().toBuffer()], 'original.png', { type: 'image/png' }) });
  const originalWrite = localMediaStorage.writeFile;
  let release!: () => void;
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => { markStarted = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  localMediaStorage.writeFile = async (file) => { markStarted(); await gate; await originalWrite(file); };

  try {
    const replacement = replaceMediaAsset(original.id, {
      file: new File([await sharp({ create: { width: 3, height: 3, channels: 3, background: '#000000' } }).png().toBuffer()], 'replacement.png', { type: 'image/png' }),
    });
    await started;
    await deleteMedia(original.id);
    release();
    await assert.rejects(replacement, { message: 'MEDIA_ASSET_NOT_FOUND' });
    assert.equal(await prisma.mediaAsset.findUnique({ where: { id: original.id } }), null);
    assert.deepEqual(await localMediaStorage.listFiles(), []);
  } finally {
    release();
    localMediaStorage.writeFile = originalWrite;
    await prisma.mediaAsset.deleteMany({ where: { id: original.id } });
    await rm(storageRoot, { recursive: true, force: true });
  }
});

dbTest('selhání storage nebo DB zachová původní média a uklidí staged soubory', async () => {
  const storageRoot = await mkdtemp(join(tmpdir(), 'ppstudio-media-replace-failures-'));
  process.env.MEDIA_STORAGE_ROOT = storageRoot;
  const [{ prisma }, { localMediaStorage }, { createMedia, replaceMediaAsset }] = await Promise.all([
    import('@/lib/prisma'),
    import('@/lib/media/local-media-storage'),
    import('./media-library'),
  ]);
  const original = await createMedia({ file: new File([await sharp({ create: { width: 2, height: 2, channels: 3, background: '#ffffff' } }).png().toBuffer()], 'original.png', { type: 'image/png' }) });
  const originalWrite = localMediaStorage.writeFile;

  try {
    const storageFailureBytes = await sharp({ create: { width: 3, height: 3, channels: 3, background: '#000000' } }).png().toBuffer();
    localMediaStorage.writeFile = async () => { throw new Error('synthetic storage failure'); };
    await assert.rejects(() => replaceMediaAsset(original.id, {
      file: new File([storageFailureBytes], 'replacement.png', { type: 'image/png' }),
    }), /synthetic storage failure/);
    localMediaStorage.writeFile = originalWrite;

    const prismaClient = prisma as unknown as { $transaction: (...args: unknown[]) => Promise<unknown> };
    const originalTransaction = prismaClient.$transaction;
    const dbFailureBytes = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#000000' } }).png().toBuffer();
    prismaClient.$transaction = async () => { throw new Error('synthetic database failure'); };
    try {
      await assert.rejects(() => replaceMediaAsset(original.id, {
        file: new File([dbFailureBytes], 'replacement.png', { type: 'image/png' }),
      }), /synthetic database failure/);
    } finally {
      prismaClient.$transaction = originalTransaction;
    }

    const stored = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: original.id } });
    assert.equal(stored.storagePath, original.storagePath);
    assert.equal(await localMediaStorage.fileExists(stored.visibility, stored.storagePath), true);
    assert.equal((await localMediaStorage.listFiles()).length, 3);

    const cleanupFailureBytes = await sharp({ create: { width: 5, height: 5, channels: 3, background: '#000000' } }).png().toBuffer();
    const originalDelete = localMediaStorage.deleteFile;
    const originalConsoleError = console.error;
    const logs: unknown[][] = [];
    localMediaStorage.deleteFile = async () => { throw new Error(`synthetic cleanup failure ${original.storagePath}`); };
    console.error = (...values: unknown[]) => { logs.push(values); };
    try {
      await replaceMediaAsset(original.id, { file: new File([cleanupFailureBytes], 'replacement.png', { type: 'image/png' }) });
    } finally {
      localMediaStorage.deleteFile = originalDelete;
      console.error = originalConsoleError;
    }
    assert.equal(logs.length, 1);
    assert.equal(logs[0]?.[0], 'Media asset filesystem cleanup failed after replacement');
    assert.equal(JSON.stringify(logs).includes(original.id), false);
    assert.equal(JSON.stringify(logs).includes(original.storagePath), false);
  } finally {
    localMediaStorage.writeFile = originalWrite;
    await prisma.mediaAsset.deleteMany({ where: { id: original.id } });
    await rm(storageRoot, { recursive: true, force: true });
  }
});
