import "server-only";

import { ServiceChangeOperation } from "@/generated/prisma/browser";
import { getPublicBookingIntroError } from "@/features/admin/lib/admin-service-validation";

import { runSerializableTransaction } from "@/lib/serializable-transaction";

export async function setServiceOperationalFlag(input: {
  serviceId: string;
  actorUserId: string;
  field: "isActive" | "isPubliclyBookable";
  value: boolean;
  expectedUpdatedAt: Date;
}) {
  return runSerializableTransaction(async (tx) => {
    const service = await tx.service.findUnique({
      where: { id: input.serviceId },
      select: { id: true, isActive: true, isPubliclyBookable: true, publicIntro: true, updatedAt: true },
    });
    if (!service) return false;

    if (service.updatedAt.getTime() !== input.expectedUpdatedAt.getTime()) return false;

    if ((input.field === "isPubliclyBookable" && input.value)
      || (input.field === "isActive" && input.value && service.isPubliclyBookable)) {
      const error = getPublicBookingIntroError(service.publicIntro);
      if (error) throw new Error(error);
    }

    if (service[input.field] === input.value) return true;

    const updated = await tx.service.updateMany({
      where: { id: service.id, updatedAt: input.expectedUpdatedAt },
      data: { [input.field]: input.value },
    });
    if (updated.count !== 1) return false;
    await tx.serviceChangeLog.create({
      data: {
        serviceId: service.id,
        actorUserId: input.actorUserId,
        operation: input.field === "isActive"
          ? ServiceChangeOperation.TOGGLE_ACTIVE
          : ServiceChangeOperation.TOGGLE_BOOKABLE,
        before: { [input.field]: service[input.field] },
        after: { [input.field]: input.value },
      },
    });
    return true;
  });
}
