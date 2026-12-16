import { createHash } from 'node:crypto';

export type ExpectedMediaFile = {
  assetId: string;
  referenceKind: 'mediaAsset' | 'voucherTemplate';
  visibility: 'PUBLIC' | 'PRIVATE';
  storagePath: string;
};

export type StoredMediaFile = { visibility: 'PUBLIC' | 'PRIVATE'; storagePath: string };

export function collectExpectedMediaFiles(input: {
  assets: Array<{ id: string; visibility: 'PUBLIC' | 'PRIVATE'; storagePath: string; optimizedStoragePath: string | null; thumbnailStoragePath: string | null }>;
  voucherTemplates: Array<{ id: string; masterStoragePath: string | null; previewStoragePath: string | null }>;
}): ExpectedMediaFile[] {
  const expected = input.assets.flatMap<ExpectedMediaFile>((asset) => [asset.storagePath, asset.optimizedStoragePath, asset.thumbnailStoragePath]
    .filter((storagePath): storagePath is string => Boolean(storagePath))
    .map((storagePath) => ({ assetId: asset.id, referenceKind: 'mediaAsset', visibility: asset.visibility, storagePath })));
  for (const template of input.voucherTemplates) {
    for (const storagePath of [template.masterStoragePath, template.previewStoragePath]) {
      if (storagePath) expected.push({ assetId: template.id, referenceKind: 'voucherTemplate', visibility: 'PRIVATE', storagePath });
    }
  }
  return expected;
}

export async function inspectMediaFiles(input: {
  expected: ExpectedMediaFile[];
  files: StoredMediaFile[];
  fileExists: (visibility: StoredMediaFile['visibility'], storagePath: string) => Promise<boolean>;
  openReadStream: (visibility: StoredMediaFile['visibility'], storagePath: string) => AsyncIterable<Uint8Array>;
}) {
  const expectedKeys = new Set(input.expected.map((file) => `${file.visibility}:${file.storagePath}`));
  const missing: ExpectedMediaFile[] = [];
  for (const file of input.expected) {
    if (!await input.fileExists(file.visibility, file.storagePath)) missing.push(file);
  }

  const orphanCandidates = input.files.filter((file) => !expectedKeys.has(`${file.visibility}:${file.storagePath}`));
  const hashes = new Map<string, string[]>();
  for (const file of input.files) {
    const hash = createHash('sha256');
    for await (const chunk of input.openReadStream(file.visibility, file.storagePath)) hash.update(chunk);
    const key = `${file.visibility}:${hash.digest('hex')}`;
    hashes.set(key, [...(hashes.get(key) ?? []), file.storagePath]);
  }

  const duplicateCandidates = [...hashes.entries()]
    .filter(([, paths]) => paths.length > 1)
    .map(([key, paths]) => ({ visibility: key.slice(0, key.indexOf(':')), sha256: key.slice(key.indexOf(':') + 1), storagePaths: paths.sort() }));

  return { missing, orphanCandidates, duplicateCandidates };
}
