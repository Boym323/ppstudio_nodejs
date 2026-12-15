import { mediaUploadPolicy } from '@/lib/media/media-config';
import type { ValidatedMediaFile } from '@/lib/media/media-types';
import sharp, { type Metadata } from 'sharp';

const expectedSharpFormat: Record<string, string> = {
  'image/jpeg': 'jpeg',
  'image/png': 'png',
  'image/webp': 'webp',
};

export function validateImageMetadata(metadata: Metadata, mimeType: string) {
  if (metadata.format !== expectedSharpFormat[mimeType]) {
    throw new Error('MEDIA_FILE_INVALID_OR_UNSAFE');
  }

  const { width, height, pages = 1 } = metadata;
  if (!width || !height || pages > mediaUploadPolicy.maxImagePages) {
    throw new Error('MEDIA_FILE_INVALID_OR_UNSAFE');
  }

  if (width > mediaUploadPolicy.maxImageDimension
    || height > mediaUploadPolicy.maxImageDimension
    || width * height > mediaUploadPolicy.maxImagePixels) {
    throw new Error('MEDIA_IMAGE_DIMENSIONS_TOO_LARGE');
  }
}

function normalizeFilename(value: string) {
  const trimmed = value.trim();

  if (!trimmed) {
    return 'upload';
  }

  return trimmed.split(/[\\/]+/).pop() ?? 'upload';
}

export async function validateMediaFile(file: File): Promise<ValidatedMediaFile> {
  if (!(file instanceof File)) {
    throw new Error('MEDIA_FILE_MISSING');
  }

  if (!file.name) {
    throw new Error('MEDIA_FILE_NAME_MISSING');
  }

  if (file.size <= 0) {
    throw new Error('MEDIA_FILE_EMPTY');
  }

  if (file.size > mediaUploadPolicy.maxFileSizeBytes) {
    throw new Error('MEDIA_FILE_TOO_LARGE');
  }

  const mimeType = file.type.trim().toLowerCase();
  const allowedExtensions = mediaUploadPolicy.allowedMimeTypes.get(mimeType);

  if (!allowedExtensions) {
    throw new Error('MEDIA_FILE_TYPE_UNSUPPORTED');
  }

  const originalFilename = normalizeFilename(file.name);
  const extension = originalFilename.split('.').pop()?.toLowerCase();

  if (!extension || !allowedExtensions.includes(extension)) {
    throw new Error('MEDIA_FILE_EXTENSION_UNSUPPORTED');
  }

  const arrayBuffer = await file.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);

  let metadata: Metadata;
  try {
    metadata = await sharp(buffer, { limitInputPixels: mediaUploadPolicy.maxImagePixels }).metadata();
  } catch {
    throw new Error('MEDIA_FILE_INVALID_OR_UNSAFE');
  }
  validateImageMetadata(metadata, mimeType);

  return {
    buffer,
    mimeType,
    extension,
    sizeBytes: buffer.byteLength,
    originalFilename,
  };
}
