import { MediaAssetVisibility, MediaStorageProvider } from '@/generated/prisma/browser';
import type { Prisma } from '@/generated/prisma/client';

import { buildMediaPublicUrl } from '@/lib/media/media-config';
import { getSafeErrorLogFields } from '@/lib/logging/safe-error';
import { getMediaStorageAdapter } from '@/lib/media/media-storage';
import { prisma } from '@/lib/prisma';
import {
  createMediaVariants,
  normalizeOriginalMediaImage,
} from '@/lib/media/media-pipeline';
import type { MediaUploadInput } from '@/lib/media/media-types';
import { validateMediaFile } from '@/lib/media/media-validation';

import {
  createMediaAsset,
  getMediaAssetById,
  listMediaAssets,
  listPublicMediaAssets,
  updateMediaAsset,
} from './media-asset-repository';
import { getMediaAssetUsage } from './media-asset-usage';

export function normalizeMediaText(value: string | null | undefined) {
  const normalized = value?.trim();
  return normalized ? normalized : null;
}

function withPublicUrl<
  T extends {
    isPublished: boolean;
    url: string;
    optimizedUrl: string | null;
    thumbnailUrl: string | null;
  },
>(asset: T) {
  return {
    ...asset,
    publicUrl: asset.isPublished ? asset.optimizedUrl ?? asset.url : null,
    thumbnailPublicUrl: asset.isPublished
      ? asset.thumbnailUrl ?? asset.optimizedUrl ?? asset.url
      : null,
    originalPublicUrl: asset.isPublished ? asset.url : null,
  };
}

type PreparedMediaUpload = {
  storageProvider: MediaStorageProvider;
  visibility: MediaAssetVisibility;
  preparedFile: ReturnType<ReturnType<typeof getMediaStorageAdapter>['prepareFile']>;
  preparedVariants: ReturnType<ReturnType<typeof getMediaStorageAdapter>['prepareVariantFile']>[];
  normalizedOriginal: Awaited<ReturnType<typeof normalizeOriginalMediaImage>>;
  validatedFile: Awaited<ReturnType<typeof validateMediaFile>>;
};

async function prepareAndWriteMediaUpload(input: MediaUploadInput): Promise<PreparedMediaUpload> {
  if (input.visibility !== undefined && input.visibility !== MediaAssetVisibility.PUBLIC) {
    throw new Error('MEDIA_VISIBILITY_UNSUPPORTED');
  }
  const visibility = MediaAssetVisibility.PUBLIC;
  const storageProvider = MediaStorageProvider.LOCAL;
  const storage = getMediaStorageAdapter(storageProvider);
  const validatedFile = await validateMediaFile(input.file);
  const normalizedOriginal = await normalizeOriginalMediaImage(validatedFile);
  await storage.ensureBaseDirectories();

  const preparedFile = storage.prepareFile({
    file: { ...validatedFile, buffer: normalizedOriginal.buffer, mimeType: normalizedOriginal.mimeType, extension: normalizedOriginal.extension, sizeBytes: normalizedOriginal.sizeBytes },
    visibility,
  });
  const preparedVariants = (await createMediaVariants(normalizedOriginal)).map((variant) => storage.prepareVariantFile({
    variant: variant.variant, source: preparedFile, buffer: variant.buffer, mimeType: variant.mimeType,
    extension: variant.extension, sizeBytes: variant.sizeBytes, width: variant.width, height: variant.height,
  }));

  try {
    await storage.writeFile({ ...preparedFile, visibility });
    await Promise.all(preparedVariants.map((variant) => storage.writeVariantFile({ ...variant, visibility })));
    return { storageProvider, visibility, preparedFile, preparedVariants, normalizedOriginal, validatedFile };
  } catch (error) {
    await removePreparedMediaFiles({ storageProvider, visibility, preparedFile, preparedVariants });
    throw error;
  }
}

async function removePreparedMediaFiles(prepared: Pick<PreparedMediaUpload, 'storageProvider' | 'visibility' | 'preparedFile' | 'preparedVariants'>) {
  const storage = getMediaStorageAdapter(prepared.storageProvider);
  const results = await Promise.allSettled([
    storage.deleteFile({ ...prepared.preparedFile, visibility: prepared.visibility }),
    ...prepared.preparedVariants.map((variant) => storage.deleteFile({ ...variant, visibility: prepared.visibility })),
  ]);
  if (results.some((result) => result.status === 'rejected')) {
    console.error('Media upload cleanup failed after an unsuccessful operation');
  }
}

function mediaAssetData(input: MediaUploadInput, prepared: PreparedMediaUpload) {
  const optimizedVariant = prepared.preparedVariants.find((variant) => variant.variant === 'optimized') ?? null;
  const thumbnailVariant = prepared.preparedVariants.find((variant) => variant.variant === 'thumbnail') ?? null;
  const { preparedFile, normalizedOriginal, validatedFile, visibility, storageProvider } = prepared;

  return {
    visibility, storageProvider,
    originalFilename: validatedFile.originalFilename, fileName: preparedFile.storedFilename,
    mimeType: preparedFile.mimeType, extension: preparedFile.extension, size: preparedFile.sizeBytes,
    width: normalizedOriginal.width, height: normalizedOriginal.height, altText: normalizeMediaText(input.altText),
    title: normalizeMediaText(input.title), storagePath: preparedFile.storagePath,
    url: buildMediaPublicUrl(preparedFile.storagePath), optimizedStoragePath: optimizedVariant?.storagePath ?? null,
    optimizedUrl: optimizedVariant ? buildMediaPublicUrl(optimizedVariant.storagePath) : null, optimizedMimeType: optimizedVariant?.mimeType ?? null,
    optimizedWidth: optimizedVariant?.width ?? null, optimizedHeight: optimizedVariant?.height ?? null, optimizedSize: optimizedVariant?.sizeBytes ?? null,
    thumbnailStoragePath: thumbnailVariant?.storagePath ?? null, thumbnailUrl: thumbnailVariant ? buildMediaPublicUrl(thumbnailVariant.storagePath) : null,
    thumbnailMimeType: thumbnailVariant?.mimeType ?? null, thumbnailWidth: thumbnailVariant?.width ?? null,
    thumbnailHeight: thumbnailVariant?.height ?? null, thumbnailSize: thumbnailVariant?.sizeBytes ?? null, isPublished: input.isPublished ?? true,
  };
}

export async function createMedia(input: MediaUploadInput) {
  const prepared = await prepareAndWriteMediaUpload(input);

  try {
    const asset = await createMediaAsset(mediaAssetData(input, prepared));

    return withPublicUrl(asset);
  } catch (error) {
    await removePreparedMediaFiles(prepared);
    throw error;
  }
}

export async function listMedia() {
  const assets = await listMediaAssets();
  return assets.map(withPublicUrl);
}

export async function listMediaPage({ page, pageSize = 48, where }: { page: number; pageSize?: number; where?: Prisma.MediaAssetWhereInput }) {
  const total = await prisma.mediaAsset.count({ where });
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, page), pageCount);
  const assets = await prisma.mediaAsset.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: (safePage - 1) * pageSize, take: pageSize });
  return { assets: assets.map(withPublicUrl), total, page: safePage, pageSize, pageCount };
}

export async function listPublishedMedia() {
  const assets = await listPublicMediaAssets();
  return assets.map((asset) => ({
    ...asset,
    publicUrl: asset.optimizedUrl ?? asset.url,
    thumbnailPublicUrl: asset.thumbnailUrl ?? asset.optimizedUrl ?? asset.url,
    originalPublicUrl: asset.url,
  }));
}

export async function updateMedia(
  id: string,
  input: {
    title?: string | null;
    altText?: string | null;
    isPublished?: boolean;
  },
) {
  const data = {
    ...(input.title !== undefined ? { title: normalizeMediaText(input.title) } : {}),
    ...(input.altText !== undefined
      ? { altText: normalizeMediaText(input.altText) }
      : {}),
    ...(input.isPublished !== undefined ? { isPublished: input.isPublished } : {}),
  };

  const asset = await updateMediaAsset(id, data);
  return withPublicUrl(asset);
}

export async function deleteMedia(id: string) {
  let asset;
  try {
    asset = await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "MediaAsset"
        WHERE "id" = ${id} AND "deletionRequestedAt" IS NULL
        FOR UPDATE
      `;
      if (locked.length === 0) throw new Error('MEDIA_ASSET_NOT_FOUND');

      const currentAsset = await tx.mediaAsset.findUniqueOrThrow({ where: { id } });
      const usage = await getMediaAssetUsage(currentAsset.id, tx);
      if (usage.isUsed) throw new Error('MEDIA_ASSET_IN_USE');

      await tx.mediaAsset.update({
        where: { id: currentAsset.id },
        data: { deletionRequestedAt: new Date() },
      });
      return tx.mediaAsset.delete({ where: { id: currentAsset.id } });
    });
  } catch (error) {
    throw mapMediaAssetDeleteError(error);
  }

  try {
    await removeStoredAssetFiles(asset);
  } catch (error) {
    console.error('Media asset filesystem cleanup failed after database deletion', {
      assetId: asset.id,
      ...getSafeErrorLogFields(error),
    });
  }
}

export function isMediaAssetForeignKeyViolation(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2003';
}

export function mapMediaAssetDeleteError(error: unknown) {
  return isMediaAssetForeignKeyViolation(error) ? new Error('MEDIA_ASSET_IN_USE') : error;
}

export async function saveMediaAsset(input: MediaUploadInput) {
  return createMedia(input);
}

export async function removeMediaAsset(id: string) {
  return deleteMedia(id);
}

export async function replaceMediaAsset(id: string, input: MediaUploadInput) {
  const target = await getMediaAssetById(id);
  if (!target) throw new Error('MEDIA_ASSET_NOT_FOUND');
  if (target.visibility !== MediaAssetVisibility.PUBLIC) {
    throw new Error('MEDIA_VISIBILITY_UNSUPPORTED');
  }

  // Nové soubory se nejprve kompletně připraví mimo aktuální záznam. Selhání
  // uploadu nebo DB update proto nemůže odebrat dosavadní funkční asset.
  const prepared = await prepareAndWriteMediaUpload(input);

  let replaced: { asset: NonNullable<Awaited<ReturnType<typeof getMediaAssetById>>>; previous: NonNullable<Awaited<ReturnType<typeof getMediaAssetById>>> };
  try {
    replaced = await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "MediaAsset"
        WHERE "id" = ${id} AND "deletionRequestedAt" IS NULL
        FOR UPDATE
      `;
      if (locked.length === 0) throw new Error('MEDIA_ASSET_NOT_FOUND');

      const previous = await tx.mediaAsset.findUniqueOrThrow({ where: { id } });
      if (previous.visibility !== MediaAssetVisibility.PUBLIC) {
        throw new Error('MEDIA_VISIBILITY_UNSUPPORTED');
      }
      const data = mediaAssetData(input, prepared);
      const asset = await tx.mediaAsset.update({
        where: { id },
        data: {
          originalFilename: data.originalFilename,
          fileName: data.fileName,
          mimeType: data.mimeType,
          extension: data.extension,
          size: data.size,
          width: data.width,
          height: data.height,
          storagePath: data.storagePath,
          url: data.url,
          optimizedStoragePath: data.optimizedStoragePath,
          optimizedUrl: data.optimizedUrl,
          optimizedMimeType: data.optimizedMimeType,
          optimizedWidth: data.optimizedWidth,
          optimizedHeight: data.optimizedHeight,
          optimizedSize: data.optimizedSize,
          thumbnailStoragePath: data.thumbnailStoragePath,
          thumbnailUrl: data.thumbnailUrl,
          thumbnailMimeType: data.thumbnailMimeType,
          thumbnailWidth: data.thumbnailWidth,
          thumbnailHeight: data.thumbnailHeight,
          thumbnailSize: data.thumbnailSize,
        },
      });
      return { asset, previous };
    });
  } catch (error) {
    await removePreparedMediaFiles(prepared);
    throw error;
  }

  // Cesta, která se uvolnila, se určí až pod stejným zámkem jako přepnutí.
  // Při souběhu tak starší operace nikdy neuklidí právě aktivní varianty.
  try {
    await removeStoredAssetFiles(replaced.previous);
  } catch {
    console.error('Media asset filesystem cleanup failed after replacement');
    // Záměrně bez rollbacku: rollback by mohl znefunkčnit právě nahrazený asset.
  }

  return withPublicUrl(replaced.asset);
}

async function removeStoredAssetFiles(asset: NonNullable<Awaited<ReturnType<typeof getMediaAssetById>>>) {
  const storage = getMediaStorageAdapter(asset.storageProvider);
  const files = [{
    visibility: asset.visibility, storagePath: asset.storagePath, storedFilename: asset.fileName,
    mimeType: asset.mimeType, sizeBytes: asset.size,
  }];
  if (asset.optimizedStoragePath && asset.optimizedMimeType && asset.optimizedSize) {
    files.push({
      visibility: asset.visibility, storagePath: asset.optimizedStoragePath,
      storedFilename: asset.optimizedStoragePath.split('/').pop() ?? asset.fileName,
      mimeType: asset.optimizedMimeType, sizeBytes: asset.optimizedSize,
    });
  }
  if (asset.thumbnailStoragePath && asset.thumbnailMimeType && asset.thumbnailSize) {
    files.push({
      visibility: asset.visibility, storagePath: asset.thumbnailStoragePath,
      storedFilename: asset.thumbnailStoragePath.split('/').pop() ?? asset.fileName,
      mimeType: asset.thumbnailMimeType, sizeBytes: asset.thumbnailSize,
    });
  }
  await Promise.all(files.map((file) => storage.deleteFile(file)));
}

export async function ensureMediaStorageReady() {
  await getMediaStorageAdapter(MediaStorageProvider.LOCAL).ensureBaseDirectories();
}
