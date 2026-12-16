import "server-only";

import { ServiceChangeOperation } from "@/generated/prisma/browser";
import { Prisma } from "@/generated/prisma/client";
import { runSerializableTransaction } from "@/lib/serializable-transaction";
import {
  isValidServiceSlug,
  SERVICE_SLUG_MAX_LENGTH,
} from "@/features/admin/lib/service-slug-validation";

export { isValidServiceSlug, normalizeServiceSlugInput, SERVICE_SLUG_MAX_LENGTH, SERVICE_SLUG_PATTERN } from "@/features/admin/lib/service-slug-validation";

export class ServiceSlugChangeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ServiceSlugChangeError";
  }
}

export async function changeServiceSlug(input: {
  serviceId: string;
  targetSlug: string;
  actorUserId: string;
  expectedUpdatedAt: Date;
}) {
  const targetSlug = input.targetSlug.trim();

  if (!isValidServiceSlug(targetSlug)) {
    throw new ServiceSlugChangeError(
      `Slug musí mít 1–${SERVICE_SLUG_MAX_LENGTH} znaků a obsahovat pouze malá písmena, číslice a jednoduché spojovníky.`,
    );
  }

  return runSerializableTransaction(async (tx) => {
    const service = await tx.service.findUnique({
      where: { id: input.serviceId },
      select: { id: true, slug: true, updatedAt: true },
    });
    if (!service) {
      throw new ServiceSlugChangeError("Službu se nepodařilo najít.");
    }
    if (service.updatedAt.getTime() !== input.expectedUpdatedAt.getTime()) {
      throw new ServiceSlugChangeError("Služba byla mezitím změněna. Obnovte detail a zkuste změnu URL znovu.");
    }

    if (service.slug === targetSlug) {
      return { changed: false as const, beforeSlug: service.slug, afterSlug: service.slug };
    }

    const [existingService, existingAlias] = await Promise.all([
      tx.service.findUnique({ where: { slug: targetSlug }, select: { id: true } }),
      tx.serviceSlugAlias.findUnique({ where: { slug: targetSlug }, select: { serviceId: true } }),
    ]);

    if (existingService || existingAlias) {
      throw new ServiceSlugChangeError(
        "Tato URL byla již použita jinou nebo historickou verzí služby. Zvolte jiný slug.",
      );
    }

    try {
      await tx.serviceSlugAlias.create({
        data: { serviceId: service.id, slug: service.slug },
      });
      const updated = await tx.service.updateMany({
        where: { id: service.id, updatedAt: input.expectedUpdatedAt },
        data: { slug: targetSlug },
      });
      if (updated.count !== 1) throw new ServiceSlugChangeError("Služba byla mezitím změněna. Obnovte detail a zkuste změnu URL znovu.");
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ServiceSlugChangeError(
          "Tato URL byla již použita jinou nebo historickou verzí služby. Zvolte jiný slug.",
        );
      }
      throw error;
    }
    await tx.serviceChangeLog.create({
      data: {
        serviceId: service.id,
        actorUserId: input.actorUserId,
        operation: ServiceChangeOperation.CHANGE_PUBLIC_SLUG,
        before: { slug: service.slug },
        after: { slug: targetSlug },
      },
    });

    return { changed: true as const, beforeSlug: service.slug, afterSlug: targetSlug };
  });
}
