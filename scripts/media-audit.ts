import 'dotenv/config';

import { createReadStream } from 'node:fs';

import { prisma } from '@/lib/prisma';
import { localMediaStorage } from '@/lib/media/local-media-storage';
import { resolveMediaAbsolutePath } from '@/lib/media/media-path';
import { collectExpectedMediaFiles, inspectMediaFiles } from './media-audit-lib';

async function main() {
  const assets = await prisma.mediaAsset.findMany({
    select: {
      id: true, visibility: true, storagePath: true, optimizedStoragePath: true, thumbnailStoragePath: true,
    },
  });
  const templates = await prisma.voucherTemplate.findMany({
    select: { id: true, masterStoragePath: true, previewStoragePath: true },
  });
  const files = await localMediaStorage.listFiles();
  const expected = collectExpectedMediaFiles({ assets, voucherTemplates: templates });
  const report = await inspectMediaFiles({
    expected,
    files,
    fileExists: (visibility, storagePath) => localMediaStorage.fileExists(visibility, storagePath),
    openReadStream: (visibility, storagePath) => createReadStream(resolveMediaAbsolutePath(visibility, storagePath)),
  });

  console.log(JSON.stringify(report, null, 2));
}

void main().finally(() => prisma.$disconnect());
