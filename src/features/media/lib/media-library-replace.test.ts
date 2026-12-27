import assert from 'node:assert/strict';
import test from 'node:test';

test('náhrada soukromého média odmítne i požadavek bez explicitní viditelnosti', async (t) => {
  process.env.NEXT_PUBLIC_APP_NAME = 'PP Studio';
  process.env.NEXT_PUBLIC_APP_URL = 'https://example.com';
  process.env.DATABASE_URL = 'postgresql://postgres:postgres@localhost:5432/ppstudio?schema=public';
  process.env.ADMIN_SESSION_SECRET = 'test-secret-value-with-at-least-32-chars';
  process.env.ADMIN_OWNER_EMAIL = 'owner@example.com';
  process.env.EMAIL_DELIVERY_MODE = 'log';

  t.mock.module('./media-asset-repository', {
    exports: {
      createMediaAsset: async () => { throw new Error('unexpected media asset creation'); },
      getMediaAssetById: async () => ({ visibility: 'PRIVATE' }),
      listMediaAssets: async () => [],
      listPublicMediaAssets: async () => [],
      updateMediaAsset: async () => { throw new Error('unexpected media asset update'); },
    },
  });
  const { replaceMediaAsset } = await import('./media-library');

  await assert.rejects(
    () => replaceMediaAsset('private-asset', { file: new File(['synthetic'], 'synthetic.txt') }),
    { message: 'MEDIA_VISIBILITY_UNSUPPORTED' },
  );
});
