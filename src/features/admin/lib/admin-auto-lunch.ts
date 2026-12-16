import "server-only";

import { z } from "zod";
import { type Prisma } from "@/generated/prisma/client";
import { type AdminArea } from "@/config/navigation";
import { prisma } from "@/lib/prisma";
import { requireAdminSectionAccess } from "./admin-guards";
import { formatDateKey, isValidDateKey, resolveWeekStart } from "./admin-slots/time";

export const AUTO_LUNCH_AUDIT_SOURCE = "auto-lunch-day-override-v1";

export const autoLunchOperationSchema = z.object({
  area: z.enum(["owner", "salon"]),
  dateKey: z.string().refine(isValidDateKey),
  operationId: z.uuid(),
});

export async function getCurrentPlannerDbUser(area: AdminArea) {
  const session = await requireAdminSectionAccess(area, "volne-terminy");
  const dbUser = await prisma.adminUser.findFirst({
    where: {
      email: {
        equals: session.email.trim(),
        mode: "insensitive",
      },
    },
    select: {
      id: true,
      role: true,
    },
  });

  return dbUser;
}

type AutoLunchOperation = z.infer<typeof autoLunchOperationSchema> & {
  actor: { id: string; role: "OWNER" | "SALON" };
};

// Recovery and the mutation compete for the same unique row. If the mutation
// already claimed it, the recovery insert waits for its transaction to settle.
export async function claimAutoLunchOperation(
  db: Pick<Prisma.TransactionClient, "availabilityOperation">,
  input: AutoLunchOperation,
  resultMessage: string,
) {
  const { count } = await db.availabilityOperation.createMany({
    data: {
      operationId: `auto-lunch:${input.actor.id}:${input.dateKey}:${input.operationId}`,
      fingerprint: AUTO_LUNCH_AUDIT_SOURCE,
      weekKey: formatDateKey(resolveWeekStart(input.dateKey)),
      resultMessage,
    },
    skipDuplicates: true,
  });
  return count === 1;
}

export async function persistAutoLunchDayMode(
  tx: Prisma.TransactionClient,
  input: AutoLunchOperation & { mode: "AUTO" | "OFF"; expectedRevision: string | null },
) {
  if (!await claimAutoLunchOperation(tx, input, "Zpracováno")) return false;

  const latest = await tx.availabilityAuditEvent.findFirst({
    where: { dateKey: input.dateKey, source: AUTO_LUNCH_AUDIT_SOURCE },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, createdAt: true },
  });
  if ((latest?.id ?? null) !== input.expectedRevision) return "stale" as const;

  const previous = await tx.autoLunchDayOverride.findUnique({ where: { dateKey: input.dateKey } });
  if ((input.mode === "OFF") === Boolean(previous)) return false;

  if (input.mode === "OFF") {
    await tx.autoLunchDayOverride.upsert({
      where: { dateKey: input.dateKey },
      create: { dateKey: input.dateKey, updatedByUserId: input.actor.id },
      update: { updatedByUserId: input.actor.id },
    });
  } else {
    await tx.autoLunchDayOverride.delete({ where: { dateKey: input.dateKey } });
  }

  await tx.availabilityAuditEvent.create({ data: {
    actorUserId: input.actor.id, actorRole: input.actor.role, adminArea: input.area, dateKey: input.dateKey,
    operation: input.mode === "OFF" ? "ADD" : "REMOVE", source: AUTO_LUNCH_AUDIT_SOURCE, operationId: input.operationId,
    before: { dayLunchMode: previous ? "OFF" : "AUTO" }, after: { dayLunchMode: input.mode },
    createdAt: new Date(Math.max(Date.now(), (latest?.createdAt.getTime() ?? 0) + 1)),
    createdSlots: [], archivedOrRemovedSlots: [],
  } });

  return true;
}
