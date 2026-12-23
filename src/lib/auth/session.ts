import { AdminRole } from "@/generated/prisma/browser";
import type { Prisma } from "@/generated/prisma/client";
import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";

import { type AdminArea, getAdminHomeHref, isAdminArea } from "@/config/navigation";
import { verifyPassword } from "@/lib/auth/password";
import {
  createSessionToken as createSessionTokenInternal,
  getSessionCookie as getSessionCookieConfig,
  SESSION_ABSOLUTE_MAX_AGE,
  shouldRejectSessionForAbsoluteAge,
  verifySessionToken as verifySessionTokenInternal,
  type SessionTokenPayload,
} from "@/lib/auth/session-token";
import { prisma } from "@/lib/prisma";

const COOKIE_NAME = getSessionCookieConfig().name;

type SessionPayload = SessionTokenPayload;

export type AdminSession = SessionPayload;

export async function authenticateAdmin(email: string, password: string) {
  const normalizedEmail = email.trim().toLowerCase();
  const dbUser = await prisma.adminUser.findUnique({
    where: {
      email: normalizedEmail,
    },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      isActive: true,
      passwordHash: true,
      authVersion: true,
    },
  });

  if (dbUser?.passwordHash) {
    if (!dbUser.isActive) {
      return null;
    }

    const isPasswordValid = await verifyPassword(password, dbUser.passwordHash);

    if (!isPasswordValid) {
      return null;
    }

    return {
      id: dbUser.id,
      email: dbUser.email,
      name: dbUser.name,
      role: dbUser.role,
      authVersion: dbUser.authVersion,
    };
  }

  return null;
}

export async function createSessionToken(
  payload: SessionPayload,
  writeLoginAudit?: (tx: Prisma.TransactionClient) => Promise<void>,
): Promise<string | null> {
  const user = await prisma.adminUser.findUnique({
    where: { id: payload.sub },
    select: { isActive: true, authVersion: true },
  });
  if (!user?.isActive || (payload.authVersion !== undefined && payload.authVersion !== user.authVersion)) {
    return null;
  }

  const nowEpochSeconds = Math.floor(Date.now() / 1000);
  const sessionStartedAt = payload.sessionStartedAt ?? nowEpochSeconds;
  const sessionId = randomUUID();
  const token = await createSessionTokenInternal({ ...payload, authVersion: user.authVersion }, {
    nowEpochSeconds,
    sessionStartedAt,
    sessionId,
  });
  const created = await prisma.$transaction(async (tx) => {
    const currentUser = await tx.adminUser.findUnique({
      where: { id: payload.sub },
      select: { isActive: true, authVersion: true },
    });
    if (
      !currentUser?.isActive ||
      currentUser.authVersion !== user.authVersion ||
      (payload.authVersion !== undefined && payload.authVersion !== currentUser.authVersion)
    ) {
      return false;
    }
    if (writeLoginAudit) {
      const updated = await tx.adminUser.updateMany({
        where: { id: payload.sub, isActive: true, authVersion: currentUser.authVersion },
        data: { lastLoginAt: new Date() },
      });
      if (updated.count !== 1) return false;
      await writeLoginAudit(tx);
    }
    await tx.adminSession.deleteMany({ where: { absoluteExpiresAt: { lte: new Date() } } });
    await tx.adminSession.create({
      data: {
        id: sessionId,
        userId: payload.sub,
        authVersion: currentUser.authVersion,
        absoluteExpiresAt: new Date((sessionStartedAt + SESSION_ABSOLUTE_MAX_AGE) * 1000),
      },
    });
    return true;
  });
  return created ? token : null;
}

export async function verifySessionToken(token: string) {
  return verifySessionTokenInternal(token);
}

export async function resolveSessionFromTokenValue(token: string): Promise<AdminSession | null> {
  let tokenPayload: SessionPayload;

  try {
    tokenPayload = await verifySessionToken(token);
  } catch {
    return null;
  }

  if (
    !tokenPayload.sub
    || typeof tokenPayload.jti !== "string"
    || !tokenPayload.jti
    || !Number.isInteger(tokenPayload.authVersion)
    || (tokenPayload.authVersion ?? -1) < 0
    || shouldRejectSessionForAbsoluteAge(tokenPayload, Math.floor(Date.now() / 1000))
  ) {
    return null;
  }

  try {
    const session = await prisma.adminSession.findUnique({
      where: { id: tokenPayload.jti },
      select: {
        userId: true,
        authVersion: true,
        absoluteExpiresAt: true,
        revokedAt: true,
        user: { select: { id: true, email: true, name: true, role: true, isActive: true, authVersion: true } },
      },
    });
    const now = new Date();
    if (
      !session ||
      session.userId !== tokenPayload.sub ||
      session.revokedAt !== null ||
      session.absoluteExpiresAt <= now ||
      session.authVersion !== tokenPayload.authVersion ||
      session.user.authVersion !== tokenPayload.authVersion ||
      !session.user.isActive
    ) {
      return null;
    }

    return {
      sub: session.user.id,
      email: session.user.email,
      name: session.user.name,
      role: session.user.role,
      authVersion: session.user.authVersion,
      jti: tokenPayload.jti,
      sessionStartedAt: tokenPayload.sessionStartedAt,
    };
  } catch {
    // Databázový výpadek nesmí změnit neověřený JWT na platnou relaci.
    return null;
  }
}

export async function revokeAdminSession(sessionId: string) {
  await prisma.adminSession.updateMany({
    where: { id: sessionId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

export async function refreshAdminSessionToken(claims: SessionTokenPayload & { jti?: string; iat?: number }, nowEpochSeconds: number) {
  if (!claims.jti || typeof claims.authVersion !== "number") return null;
  const session = await prisma.adminSession.findUnique({
    where: { id: claims.jti },
    select: { userId: true, authVersion: true, absoluteExpiresAt: true, revokedAt: true, user: { select: { isActive: true, authVersion: true } } },
  });
  if (
    !session || session.userId !== claims.sub || session.revokedAt || session.authVersion !== claims.authVersion ||
    session.user.authVersion !== claims.authVersion || !session.user.isActive || session.absoluteExpiresAt <= new Date(nowEpochSeconds * 1000)
  ) return null;

  return createSessionTokenInternal({
    sub: claims.sub,
    email: claims.email,
    name: claims.name,
    role: claims.role,
    authVersion: claims.authVersion,
  }, {
    nowEpochSeconds,
    sessionStartedAt: claims.sessionStartedAt ?? claims.iat ?? nowEpochSeconds,
    sessionId: claims.jti,
  });
}

export async function getSession() {
  const cookieStore = await cookies();
  const token = cookieStore.get(COOKIE_NAME)?.value;

  if (!token) {
    return null;
  }

  return resolveSessionFromTokenValue(token);
}

export async function requireSession() {
  const session = await getSession();

  if (!session) {
    redirect("/admin/prihlaseni");
  }

  return session;
}

export async function requireRole(allowedRoles: AdminRole[]) {
  const session = await requireSession();

  if (!allowedRoles.includes(session.role)) {
    redirect(getAdminHomeHref(session.role));
  }

  return session;
}

export async function requireAdminArea(area: AdminArea) {
  if (!isAdminArea(area)) notFound();
  if (area === "owner") {
    return requireRole([AdminRole.OWNER]);
  }

  return requireRole([AdminRole.OWNER, AdminRole.SALON]);
}

export function getSessionCookie() {
  return getSessionCookieConfig();
}
