import assert from 'node:assert/strict';
import test from 'node:test';

function setTestEnv() {
  process.env.NEXT_PUBLIC_APP_NAME = 'PP Studio';
  process.env.NEXT_PUBLIC_APP_URL = 'https://example.com';
  process.env.DATABASE_URL = 'postgresql://postgres:postgres@localhost:5432/ppstudio?schema=public';
  process.env.ADMIN_SESSION_SECRET = 'test-secret-value-with-at-least-32-chars';
  process.env.ADMIN_OWNER_EMAIL = 'owner@example.com';
  process.env.EMAIL_DELIVERY_MODE = 'log';
}

test('P2003 při delete MediaAsset se rozpozná jako konflikt usage', async () => {
  setTestEnv();
  const { mapMediaAssetDeleteError } = await import('./media-library');
  assert.equal((mapMediaAssetDeleteError({ code: 'P2003' }) as Error).message, 'MEDIA_ASSET_IN_USE');
  const originalError = new Error('MEDIA_ASSET_NOT_FOUND');
  assert.equal(mapMediaAssetDeleteError(originalError), originalError);
});

test('upload média odmítne nepodporovanou PRIVATE visibility před zápisem souboru', async () => {
  setTestEnv();
  const { createMedia } = await import('./media-library');
  await assert.rejects(
    () => createMedia({ file: new File(['synthetic'], 'synthetic.txt'), visibility: 'PRIVATE' as never }),
    { message: 'MEDIA_VISIBILITY_UNSUPPORTED' },
  );
});

test('náhrada soukromého média odmítne i požadavek bez explicitní viditelnosti', async (t) => {
  setTestEnv();
  const { prisma } = await import('@/lib/prisma');
  const { replaceMediaAsset } = await import('./media-library');
  t.mock.method(prisma.mediaAsset, 'findFirst', async () => ({ visibility: 'PRIVATE' }));
  await assert.rejects(
    () => replaceMediaAsset('private-asset', { file: new File(['synthetic'], 'synthetic.txt') }),
    { message: 'MEDIA_VISIBILITY_UNSUPPORTED' },
  );
});
