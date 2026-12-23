import { AdminSecurityEventResult, AdminSecurityEventType, Prisma } from "@/generated/prisma/client";
import { z } from "zod";

import { getTrustedClientIp, shouldRequireTrustedClientIp } from "@/lib/http/trusted-client-ip";
import { getTrustedRequestId } from "@/lib/http/request-id";
import { logSafeServerError } from "@/lib/logging/server-error";
import { alertLogSinkFailure } from "@/lib/logging/logging-alerts";
import { prisma } from "@/lib/prisma";
import { consumeAtomicRateLimit, releaseAtomicRateLimitReservation } from "@/lib/security/atomic-rate-limit";

const ADMIN_LOGIN_ATTEMPT_WINDOW_MS = 10 * 60 * 1000;
const ADMIN_LOGIN_MAX_ATTEMPTS_PER_IP = 20;
const ADMIN_LOGIN_MAX_FAILED_ATTEMPTS_PER_EMAIL = 6;
const ADMIN_LOGIN_MAX_ORIGIN_AUDITS_PER_WINDOW = 5;

const ADMIN_LOGIN_FAILURE_CODE_PREFIX = "ADMIN_LOGIN_";
const ADMIN_LOGIN_IP_SCOPE = "admin-login-ip";
const ADMIN_LOGIN_EMAIL_SCOPE = "admin-login-email-failure";
const ADMIN_LOGIN_ORIGIN_AUDIT_SCOPE = "admin-login-origin-audit";

export const adminLoginEmailSchema = z.email().max(254);

type AdminLoginOutcome = "SUCCESS" | "INVALID_PAYLOAD" | "INVALID_CREDENTIALS" | "RATE_LIMITED" | "FINGERPRINT_UNAVAILABLE" | "ORIGIN_REJECTED";
export type AdminLoginAttemptMetadata = {
  ipAddress?: string;
  emailAddress?: string;
  userAgent?: string;
  requestId?: string;
};

const outcomeToLogMapping: Record<
  AdminLoginOutcome,
  {
    result: AdminSecurityEventResult;
    reasonCode: string;
  }
> = {
  SUCCESS: {
    result: AdminSecurityEventResult.SUCCESS,
    reasonCode: `${ADMIN_LOGIN_FAILURE_CODE_PREFIX}SUCCESS`,
  },
  INVALID_PAYLOAD: {
    result: AdminSecurityEventResult.FAILURE,
    reasonCode: `${ADMIN_LOGIN_FAILURE_CODE_PREFIX}INVALID_PAYLOAD`,
  },
  INVALID_CREDENTIALS: {
    result: AdminSecurityEventResult.FAILURE,
    reasonCode: `${ADMIN_LOGIN_FAILURE_CODE_PREFIX}INVALID_CREDENTIALS`,
  },
  RATE_LIMITED: {
    result: AdminSecurityEventResult.BLOCKED,
    reasonCode: `${ADMIN_LOGIN_FAILURE_CODE_PREFIX}RATE_LIMITED`,
  },
  FINGERPRINT_UNAVAILABLE: {
    result: AdminSecurityEventResult.BLOCKED,
    reasonCode: `${ADMIN_LOGIN_FAILURE_CODE_PREFIX}FINGERPRINT_UNAVAILABLE`,
  },
  ORIGIN_REJECTED: {
    result: AdminSecurityEventResult.BLOCKED,
    reasonCode: "ORIGIN_REJECTED",
  },
};

export function normalizeAdminLoginEmail(value: FormDataEntryValue | null) {
  if (typeof value !== "string") {
    return undefined;
  }

  const normalized = value.trim().toLowerCase();
  const parsed = adminLoginEmailSchema.safeParse(normalized);
  return parsed.success ? parsed.data : undefined;
}

export function extractClientIp(requestHeaders: Headers) {
  return getTrustedClientIp(requestHeaders);
}

export function getAdminLoginAttemptMetadata(requestHeaders: Headers, normalizedEmail?: string): AdminLoginAttemptMetadata {
  const clientIp = extractClientIp(requestHeaders);
  const userAgent = requestHeaders.get("user-agent")?.slice(0, 256) ?? undefined;
  return {
    ipAddress: clientIp,
    emailAddress: normalizedEmail,
    userAgent,
    requestId: getTrustedRequestId(requestHeaders),
  };
}

export function isAdminLoginRateLimited({
  ipAttempts,
  emailFailures,
}: {
  ipAttempts: number;
  emailFailures: number;
}) {
  return (
    ipAttempts >= ADMIN_LOGIN_MAX_ATTEMPTS_PER_IP ||
    emailFailures >= ADMIN_LOGIN_MAX_FAILED_ATTEMPTS_PER_EMAIL
  );
}

export async function consumeAdminLoginRateLimit({
  ipAddress, emailAddress,
}: Pick<AdminLoginAttemptMetadata, "ipAddress" | "emailAddress">) {
  const ip = await consumeAtomicRateLimit({
    scope: ADMIN_LOGIN_IP_SCOPE,
    sourceKey: ipAddress,
    limit: ADMIN_LOGIN_MAX_ATTEMPTS_PER_IP,
    windowMs: ADMIN_LOGIN_ATTEMPT_WINDOW_MS,
    requireSourceKey: shouldRequireTrustedClientIp(),
  });
  const ipAttempts = ip.attempts;
  if (ip.failure) return { allowed: false, ipAttempts: 0, emailFailures: 0, failure: ip.failure };
  if (!ip.allowed) return { allowed: false, ipAttempts, emailFailures: 0 };
  const email = await consumeAtomicRateLimit({
    scope: ADMIN_LOGIN_EMAIL_SCOPE,
    sourceKey: emailAddress,
    limit: ADMIN_LOGIN_MAX_FAILED_ATTEMPTS_PER_EMAIL,
    windowMs: ADMIN_LOGIN_ATTEMPT_WINDOW_MS,
  });
  return { allowed: email.allowed, ipAttempts, emailFailures: email.attempts, emailReservationId: email.reservationId };
}

export const releaseAdminLoginEmailReservation = releaseAtomicRateLimitReservation;

export class AdminLoginAuditWriteError extends Error {
  constructor(cause?: unknown) {
    super("Failed to write admin login security event", { cause });
  }
}

export async function reportAdminLoginAuditFailure(error: unknown) {
  await logSafeServerError("Failed to write admin login security event", error);
  await alertLogSinkFailure("ADMIN_LOGIN");
}

export async function writeAdminLoginAttemptLog({
  loginOutcome,
  ipAddress,
  emailAddress,
  userAgent,
  metadata,
  actorAdminUserId,
  requestId,
}: {
  loginOutcome: AdminLoginOutcome;
  ipAddress?: string;
  emailAddress?: string;
  userAgent?: string;
  metadata?: Prisma.InputJsonValue;
  actorAdminUserId?: string;
  requestId?: string;
}, tx?: Prisma.TransactionClient) {
  const mapping = outcomeToLogMapping[loginOutcome];

  try {
    if (loginOutcome === "ORIGIN_REJECTED") {
      const auditLimit = await consumeAtomicRateLimit({
        scope: ADMIN_LOGIN_ORIGIN_AUDIT_SCOPE,
        sourceKey: "global",
        limit: ADMIN_LOGIN_MAX_ORIGIN_AUDITS_PER_WINDOW,
        windowMs: ADMIN_LOGIN_ATTEMPT_WINDOW_MS,
      });
      if (!auditLimit.allowed) return false;
    }

    await (tx ?? prisma).adminSecurityEvent.create({
      data: {
        eventType: AdminSecurityEventType.ADMIN_LOGIN,
        result: mapping.result,
        reasonCode: mapping.reasonCode,
        emailAddress,
        userAgent,
        metadata,
        actorAdminUserId,
        requestId,
        requestPath: "/api/auth/login",
        requestMethod: "POST",
        ipAddress,
      },
    });
    return true;
  } catch (error) {
    if (tx) throw new AdminLoginAuditWriteError(error);
    await reportAdminLoginAuditFailure(error);
    return false;
  }
}
