import assert from 'node:assert/strict';
import test from 'node:test';
import sharp, { type Metadata, type Sharp } from 'sharp';

function setTestEnv() {
  process.env.NEXT_PUBLIC_APP_NAME = 'PP Studio';
  process.env.NEXT_PUBLIC_APP_URL = 'https://example.com';
  process.env.DATABASE_URL = 'postgresql://postgres:postgres@localhost:5432/ppstudio?schema=public';
  process.env.ADMIN_SESSION_SECRET = 'test-secret-value-with-at-least-32-chars';
  process.env.ADMIN_OWNER_EMAIL = 'owner@example.com';
  process.env.ADMIN_OWNER_PASSWORD = 'change-me-owner';
  process.env.ADMIN_STAFF_EMAIL = 'staff@example.com';
  process.env.ADMIN_STAFF_PASSWORD = 'change-me-staff';
  process.env.EMAIL_DELIVERY_MODE = 'log';
}

async function loadMediaValidation() {
  setTestEnv();
  return import('@/lib/media/media-validation');
}

test('validateMediaFile accepts supported image uploads', async () => {
  const { validateMediaFile } = await loadMediaValidation();
  for (const [mimeType, extension, encode] of [
    ['image/jpeg', 'jpg', (image: Sharp) => image.jpeg()],
    ['image/png', 'png', (image: Sharp) => image.png()],
    ['image/webp', 'webp', (image: Sharp) => image.webp()],
  ] as const) {
    const bytes = await encode(sharp({ create: { width: 3, height: 2, channels: 3, background: '#aabbcc' } })).toBuffer();
    const result = await validateMediaFile(new File([bytes], `certificate.${extension}`, { type: mimeType }));

    assert.equal(result.originalFilename, `certificate.${extension}`);
    assert.equal(result.extension, extension);
    assert.equal(result.mimeType, mimeType);
    assert.equal(result.sizeBytes, bytes.byteLength);
  }
});

test('validateMediaFile rejects unsupported mime types', async () => {
  const { validateMediaFile } = await loadMediaValidation();
  const file = new File([Buffer.from('pdf')], 'certificate.pdf', {
    type: 'application/pdf',
  });

  await assert.rejects(() => validateMediaFile(file), /MEDIA_FILE_TYPE_UNSUPPORTED/);
});

test('validateMediaFile checks actual encoding, corruption, and image size before transformation', async () => {
  const { validateMediaFile } = await loadMediaValidation();
  const png = await sharp({ create: { width: 1, height: 1, channels: 3, background: '#fff' } }).png().toBuffer();
  await assert.rejects(() => validateMediaFile(new File([png], 'mismatch.jpg', { type: 'image/jpeg' })), /MEDIA_FILE_INVALID_OR_UNSAFE/);
  await assert.rejects(() => validateMediaFile(new File([Buffer.from('not an image')], 'broken.png', { type: 'image/png' })), /MEDIA_FILE_INVALID_OR_UNSAFE/);

  const wideImage = await sharp({ create: { width: 12_001, height: 1, channels: 3, background: '#fff' } }).png().toBuffer();
  await assert.rejects(() => validateMediaFile(new File([wideImage], 'too-wide.png', { type: 'image/png' })), /MEDIA_IMAGE_DIMENSIONS_TOO_LARGE/);
});

test('media metadata policy rejects excessive decoded pixels and multiple frames', async () => {
  const { validateImageMetadata } = await loadMediaValidation();

  assert.throws(() => validateImageMetadata({ format: 'jpeg', width: 6_500, height: 6_500 } as Metadata, 'image/jpeg'), /MEDIA_IMAGE_DIMENSIONS_TOO_LARGE/);
  assert.throws(() => validateImageMetadata({ format: 'webp', width: 100, height: 100, pages: 2 } as Metadata, 'image/webp'), /MEDIA_FILE_INVALID_OR_UNSAFE/);
});

test('image normalization preserves EXIF auto-rotation for mobile photos', async () => {
  const { validateMediaFile } = await loadMediaValidation();
  const { normalizeOriginalMediaImage } = await import('./media-pipeline');
  const bytes = await sharp({ create: { width: 3, height: 2, channels: 3, background: '#fff' } }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const validated = await validateMediaFile(new File([bytes], 'rotated.jpg', { type: 'image/jpeg' }));
  const normalized = await normalizeOriginalMediaImage(validated);

  assert.equal(normalized.width, 2);
  assert.equal(normalized.height, 3);
});
