import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const actionPath = new URL('./media-actions.ts', import.meta.url);

async function actionSource() {
  return readFile(actionPath, 'utf8');
}

function actionBlock(source: string, name: string, nextName: string) {
  return source.slice(source.indexOf(`export async function ${name}`), source.indexOf(`export async function ${nextName}`));
}

test('akce metadat zapisuje jen title a altText se stejnou autorizací a návratem', async () => {
  const source = await actionSource();
  const metadataAction = actionBlock(source, 'updateMediaMetadataAction', 'updateMediaPublicationAction');

  assert.match(metadataAction, /updateMediaMetadataSchema\.safeParse/);
  assert.match(metadataAction, /requireAdminSectionAccess\(parsed\.data\.area, 'media'\)/);
  assert.match(metadataAction, /title: normalizeOptionalText\(parsed\.data\.title\)/);
  assert.match(metadataAction, /altText: normalizeOptionalText\(parsed\.data\.altText\)/);
  assert.doesNotMatch(metadataAction, /isPublished/);
  assert.match(metadataAction, /flashUrl\(parsed\.data\.area, formData\.get\('returnTo'\), 'media-update-success'\)/);
});

test('akce publikace přijímá a zapisuje jen isPublished se stejnou autorizací a návratem', async () => {
  const source = await actionSource();
  const publicationAction = actionBlock(source, 'updateMediaPublicationAction', 'deleteMediaAction');

  assert.match(publicationAction, /updateMediaPublicationSchema\.safeParse/);
  assert.match(publicationAction, /isPublished: formData\.get\('isPublished'\)/);
  assert.match(publicationAction, /requireAdminSectionAccess\(parsed\.data\.area, 'media'\)/);
  assert.match(publicationAction, /isPublished: parsed\.data\.isPublished/);
  assert.doesNotMatch(publicationAction, /formData\.get\('title'\)|formData\.get\('altText'\)|title:|altText:/);
  assert.match(publicationAction, /flashUrl\(parsed\.data\.area, formData\.get\('returnTo'\), 'media-update-success'\)/);
});

test('membership veřejných kolekcí autorizovaně odmítá jen nové neveřejné assety a zachovává návrat', async () => {
  const [source, pageSource] = await Promise.all([
    actionSource(),
    readFile(new URL('../components/admin-media-page.tsx', import.meta.url), 'utf8'),
  ]);
  const membershipAction = actionBlock(source, 'updateMediaCollectionMembershipAction', 'updateMediaMetadataAction');

  assert.match(membershipAction, /action !== 'add' && action !== 'save' && action !== 'remove' && action !== 'move'/);
  assert.match(membershipAction, /requireAdminSectionAccess\(area, 'media'\)/);
  assert.match(membershipAction, /collectionType === MediaCollectionType\.STUDIO_GALLERY \|\| collectionType === MediaCollectionType\.CERTIFICATES \|\| collectionType === MediaCollectionType\.REFERENCES[\s\S]*\{ requirePublicAsset: true \}/);
  assert.match(membershipAction, /if \(!membership\) redirect\(flashUrl\(area, formData\.get\('returnTo'\), 'media-membership-asset-not-public'\)\)/);
  assert.match(membershipAction, /if \(action === 'remove'\) \{[\s\S]*mediaCollectionItem\.deleteMany/);
  assert.match(membershipAction, /redirect\(flashUrl\(area, formData\.get\('returnTo'\), 'media-membership-success'\)\)/);
  assert.match(pageSource, /'media-membership-asset-not-public': 'Vybrané médium musí být publikované, než jej lze přidat do kolekce\.'/);
});

test('upload i náhrada odmítnou soukromou viditelnost před zápisem', async (t) => {
  const authorize = t.mock.fn(async () => undefined);
  const write = t.mock.fn(async () => undefined);
  const lookup = t.mock.fn(async () => ({ isPublished: true }));
  t.mock.module('next/navigation', { exports: { redirect: (url: string) => { throw new Error(url); } } });
  t.mock.module('next/cache', { exports: { revalidatePath: () => undefined } });
  t.mock.module('@/features/admin/lib/admin-guards', { exports: { requireAdminSectionAccess: authorize } });
  t.mock.module('@/lib/prisma', { exports: { prisma: { mediaAsset: { findUnique: lookup } } } });
  t.mock.module('@/features/media/lib/media-library', { exports: {
    createMedia: write, replaceMediaAsset: write, deleteMedia: write, updateMedia: write,
  } });
  t.mock.module('@/features/media/lib/media-collection-order', { exports: {
    moveMediaCollectionItem: write, saveMediaCollectionMembership: write,
  } });
  const { uploadMediaAction, replaceMediaAction } = await import('./media-actions');
  const form = new FormData();
  form.set('area', 'owner');
  form.set('assetId', 'synthetic-asset');
  form.set('title', '');
  form.set('altText', '');
  form.set('file', new File(['synthetic'], 'test.png', { type: 'image/png' }));
  for (const values of [['PRIVATE'], ['PUBLIC', 'PRIVATE'], ['UNKNOWN']]) {
    form.delete('visibility');
    for (const value of values) form.append('visibility', value);
    await assert.rejects(uploadMediaAction(form), /flash=media-upload-failed/);
    await assert.rejects(replaceMediaAction(form), /flash=media-replace-invalid-payload/);
  }
  assert.equal(authorize.mock.callCount(), 6);
  assert.equal(lookup.mock.callCount(), 0);
  assert.equal(write.mock.callCount(), 0);

  form.delete('visibility');
  await assert.rejects(uploadMediaAction(form), /flash=media-upload-success/);
  form.set('visibility', 'PUBLIC');
  await assert.rejects(replaceMediaAction(form), /flash=media-replace-success/);
  assert.equal(write.mock.callCount(), 2);
});
