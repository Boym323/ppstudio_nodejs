import "server-only";

import { AdminRole, AdminSecurityEventResult, AdminSecurityEventType } from "@/generated/prisma/browser";

import { hashPassword } from "@/lib/auth/password";
import { prisma } from "@/lib/prisma";

export async function recoverAdminOwner({
  email,
  name,
  password,
}: {
  email: string;
  name: string;
  password: string;
}) {
  const normalizedEmail = email.trim().toLowerCase();
  const normalizedName = name.trim();
  const passwordHash = await hashPassword(password);

  return prisma.$transaction(async (tx) => {
    const user = await tx.adminUser.upsert({
      where: { email: normalizedEmail },
      create: {
        email: normalizedEmail,
        name: normalizedName,
        passwordHash,
        role: AdminRole.OWNER,
        isActive: true,
        authVersion: 1,
      },
      update: {
        name: normalizedName,
        passwordHash,
        role: AdminRole.OWNER,
        isActive: true,
        authVersion: { increment: 1 },
      },
      select: { id: true, email: true, name: true },
    });

    await tx.adminSession.updateMany({
      where: { userId: user.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    await tx.adminUserInviteToken.updateMany({
      where: { userId: user.id, usedAt: null, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    await tx.adminSecurityEvent.create({
      data: {
        eventType: AdminSecurityEventType.ADMIN_RECOVERY,
        result: AdminSecurityEventResult.SUCCESS,
        reasonCode: "ADMIN_RECOVERY_OWNER_RESTORED",
        actorAdminUserId: user.id,
        emailAddress: normalizedEmail,
        userAgent: "offline-admin-recovery-cli",
        metadata: {
          source: "npm run admin:recover-owner",
        },
      },
    });

    return user;
  });
}
