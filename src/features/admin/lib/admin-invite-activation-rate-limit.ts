import { AdminSecurityEventResult, AdminSecurityEventType, Prisma } from "@/generated/prisma/client";

import { getTrustedClientIp, shouldRequireTrustedClientIp } from "@/lib/http/trusted-client-ip";
import { getTrustedRequestId } from "@/lib/http/request-id";
import { logSafeServerError } from "@/lib/logging/server-error";
import { alertLogSinkFailure } from "@/lib/logging/logging-alerts";
import { prisma } from "@/lib/prisma";
import { consumeAtomicRateLimit } from "@/lib/security/atomic-rate-limit";

const ADMIN_INVITE_ACTIVATION_ATTEMPT_WINDOW_MS = 10 * 60 * 1000;
const ADMIN_INVITE_ACTIVATION_MAX_ATTEMPTS_PER_IP = 10;
const ADMIN_INVITE_ACTIVATION_FAILURE_CODE_PREFIX = "ADMIN_INVITE_ACTIVATION_";
const ADMIN_INVITE_ACTIVATION_IP_SCOPE = "admin-invite-activation-ip";

export type AdminInviteActivationAuditOutcome =
  | "SUCCESS"
  | "INVALID"
  | "ALREADY_USED"
  | "EXPIRED"
  | "USER_INACTIVE"
  | "RATE_LIMITED"
  | "FINGERPRINT_UNAVAILABLE";

const outcomeToLogMapping: Record<
  AdminInviteActivationAuditOutcome,
  {
    result: AdminSecurityEventResult;
    reasonCode: string;
  }
> = {
  SUCCESS: {
    result: AdminSecurityEventResult.SUCCESS,
    reasonCode: `${ADMIN_INVITE_ACTIVATION_FAILURE_CODE_PREFIX}SUCCESS`,
  },
  INVALID: {
    result: AdminSecurityEventResult.FAILURE,
    reasonCode: `${ADMIN_INVITE_ACTIVATION_FAILURE_CODE_PREFIX}INVALID`,
  },
  ALREADY_USED: {
    result: AdminSecurityEventResult.FAILURE,
    reasonCode: `${ADMIN_INVITE_ACTIVATION_FAILURE_CODE_PREFIX}ALREADY_USED`,
  },
  EXPIRED: {
    result: AdminSecurityEventResult.FAILURE,
    reasonCode: `${ADMIN_INVITE_ACTIVATION_FAILURE_CODE_PREFIX}EXPIRED`,
  },
  USER_INACTIVE: {
    result: AdminSecurityEventResult.FAILURE,
    reasonCode: `${ADMIN_INVITE_ACTIVATION_FAILURE_CODE_PREFIX}USER_INACTIVE`,
  },
  RATE_LIMITED: {
    result: AdminSecurityEventResult.BLOCKED,
    reasonCode: `${ADMIN_INVITE_ACTIVATION_FAILURE_CODE_PREFIX}RATE_LIMITED`,
  },
  FINGERPRINT_UNAVAILABLE: {
    result: AdminSecurityEventResult.BLOCKED,
    reasonCode: `${ADMIN_INVITE_ACTIVATION_FAILURE_CODE_PREFIX}FINGERPRINT_UNAVAILABLE`,
  },
};

export function getAdminInviteActivationAttemptMetadata(requestHeaders: Headers) {
  const clientIp = getTrustedClientIp(requestHeaders);
  const userAgent = requestHeaders.get("user-agent")?.slice(0, 256) ?? undefined;

  return {
    ipAddress: clientIp,
    userAgent,
    requestId: getTrustedRequestId(requestHeaders),
  };
}

export function isAdminInviteActivationRateLimited(ipAttempts: number) {
  return ipAttempts >= ADMIN_INVITE_ACTIVATION_MAX_ATTEMPTS_PER_IP;
}

export function consumeAdminInviteActivationRateLimit(ipAddress?: string) {
  return consumeAtomicRateLimit({
    scope: ADMIN_INVITE_ACTIVATION_IP_SCOPE,
    sourceKey: ipAddress,
    limit: ADMIN_INVITE_ACTIVATION_MAX_ATTEMPTS_PER_IP,
    windowMs: ADMIN_INVITE_ACTIVATION_ATTEMPT_WINDOW_MS,
    requireSourceKey: shouldRequireTrustedClientIp(),
  });
}

export async function writeAdminInviteActivationAttemptLog({
  auditOutcome,
  ipAddress,
  userAgent,
  metadata,
  requestId,
}: {
  auditOutcome: AdminInviteActivationAuditOutcome;
  ipAddress?: string;
  userAgent?: string;
  metadata?: Prisma.InputJsonValue;
  requestId?: string;
}) {
  const mapping = outcomeToLogMapping[auditOutcome];

  try {
    await prisma.adminSecurityEvent.create({
      data: {
        eventType: AdminSecurityEventType.ADMIN_INVITE_ACTIVATION,
        result: mapping.result,
        reasonCode: mapping.reasonCode,
        requestId,
        requestPath: "/admin/pozvanka/[token]",
        requestMethod: "POST",
        ipAddress,
        userAgent,
        metadata,
      },
    });
  } catch (error) {
    await logSafeServerError("Failed to write admin invite activation security event", error);
    await alertLogSinkFailure("ADMIN_INVITE_ACTIVATION");
  }
}
