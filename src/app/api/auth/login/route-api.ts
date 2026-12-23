import { NextResponse } from "next/server";
import { z } from "zod";

import type { Prisma } from "@/generated/prisma/client";
import { getAdminHomeHref } from "@/config/navigation";
import {
  authenticateAdmin,
  createSessionToken,
  getSessionCookie,
} from "@/lib/auth/session";
import {
  adminLoginEmailSchema,
  AdminLoginAuditWriteError,
  getAdminLoginAttemptMetadata,
  consumeAdminLoginRateLimit,
  normalizeAdminLoginEmail,
  releaseAdminLoginEmailReservation,
  reportAdminLoginAuditFailure,
  writeAdminLoginAttemptLog,
} from "@/lib/auth/admin-login-rate-limit";
import { buildAbsoluteUrl, isSameOriginAdminRequest } from "@/lib/http/request-origin";
import { getOrCreateRequestId } from "@/lib/http/request-id";

const loginSchema = z.object({
  email: adminLoginEmailSchema,
  password: z.string().min(8),
  next: z.string().optional(),
});

type AdminLoginRouteDependencies = {
  authenticateAdmin: typeof authenticateAdmin;
  createSessionToken: typeof createSessionToken;
  getSessionCookie: typeof getSessionCookie;
  getAdminLoginAttemptMetadata: typeof getAdminLoginAttemptMetadata;
  consumeAdminLoginRateLimit: typeof consumeAdminLoginRateLimit;
  releaseAdminLoginEmailReservation: typeof releaseAdminLoginEmailReservation;
  normalizeAdminLoginEmail: typeof normalizeAdminLoginEmail;
  writeAdminLoginAttemptLog: (input: Parameters<typeof writeAdminLoginAttemptLog>[0], tx?: Prisma.TransactionClient) => Promise<boolean | void>;
  reportAdminLoginAuditFailure?: typeof reportAdminLoginAuditFailure;
  buildAbsoluteUrl: typeof buildAbsoluteUrl;
  isSameOriginAdminRequest: typeof isSameOriginAdminRequest;
};

const defaultAdminLoginRouteDependencies: AdminLoginRouteDependencies = {
  authenticateAdmin,
  createSessionToken,
  getSessionCookie,
  getAdminLoginAttemptMetadata,
  consumeAdminLoginRateLimit,
  releaseAdminLoginEmailReservation,
  normalizeAdminLoginEmail,
  writeAdminLoginAttemptLog,
  reportAdminLoginAuditFailure,
  buildAbsoluteUrl,
  isSameOriginAdminRequest,
};

function normalizeAdminLoginNextPath(value: FormDataEntryValue | null) {
  if (typeof value !== "string") {
    return undefined;
  }

  const normalized = value.trim();

  if (
    !normalized ||
    !normalized.startsWith("/") ||
    normalized.startsWith("//") ||
    normalized.includes("\\") ||
    !normalized.startsWith("/admin")
  ) {
    return undefined;
  }

  return normalized;
}

function isSecureRequest(request: Request) {
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();

  return (forwardedProto ?? new URL(request.url).protocol.replace(":", "")) === "https";
}

export function createAdminLoginRouteApi(
  dependencies: AdminLoginRouteDependencies = defaultAdminLoginRouteDependencies,
) {
  return {
    async POST(request: Request) {
      const requestId = getOrCreateRequestId(request.headers);
      const redirectTo = (path: string) => {
        const response = NextResponse.redirect(dependencies.buildAbsoluteUrl(request, path), 303);
        response.headers.set("x-request-id", requestId);
        return response;
      };

      if (!dependencies.isSameOriginAdminRequest(request)) {
        const loginAttemptMetadata = dependencies.getAdminLoginAttemptMetadata(request.headers);
        await dependencies.writeAdminLoginAttemptLog({
          loginOutcome: "ORIGIN_REJECTED",
          ipAddress: loginAttemptMetadata.ipAddress,
          userAgent: loginAttemptMetadata.userAgent,
          requestId,
        });
        return redirectTo("/admin/prihlaseni?error=origin_check_failed");
      }

      const formData = await request.formData();
      const normalizedEmail = dependencies.normalizeAdminLoginEmail(formData.get("email"));
      const loginAttemptMetadata = dependencies.getAdminLoginAttemptMetadata(
        request.headers,
        normalizedEmail,
      );

      const rateLimit = await dependencies.consumeAdminLoginRateLimit({
        ipAddress: loginAttemptMetadata.ipAddress,
        emailAddress: loginAttemptMetadata.emailAddress,
      });
      const { ipAttempts, emailFailures } = rateLimit;

      if (!rateLimit.allowed) {
        if (rateLimit.failure === "fingerprint-unavailable") {
          await dependencies.writeAdminLoginAttemptLog({
            loginOutcome: "FINGERPRINT_UNAVAILABLE",
            ipAddress: loginAttemptMetadata.ipAddress,
            emailAddress: loginAttemptMetadata.emailAddress,
            userAgent: loginAttemptMetadata.userAgent,
            requestId,
          });
          return redirectTo("/admin/prihlaseni?error=rate_limit_unavailable");
        }
        await dependencies.writeAdminLoginAttemptLog({
          loginOutcome: "RATE_LIMITED",
          ipAddress: loginAttemptMetadata.ipAddress,
          emailAddress: loginAttemptMetadata.emailAddress,
          userAgent: loginAttemptMetadata.userAgent,
          requestId,
          metadata: {
            ipAttempts,
            emailFailures,
          },
        });

        return redirectTo("/admin/prihlaseni?error=rate_limited");
      }

      const result = loginSchema.safeParse({
        email: formData.get("email"),
        password: formData.get("password"),
        next: normalizeAdminLoginNextPath(formData.get("next")),
      });

      if (!result.success) {
        await dependencies.writeAdminLoginAttemptLog({
          loginOutcome: "INVALID_PAYLOAD",
          ipAddress: loginAttemptMetadata.ipAddress,
          emailAddress: loginAttemptMetadata.emailAddress,
          userAgent: loginAttemptMetadata.userAgent,
          requestId,
        });

        return redirectTo("/admin/prihlaseni?error=invalid_payload");
      }

      const authenticatedUser = await dependencies.authenticateAdmin(
        result.data.email,
        result.data.password,
      );

      if (!authenticatedUser) {
        await dependencies.writeAdminLoginAttemptLog({
          loginOutcome: "INVALID_CREDENTIALS",
          ipAddress: loginAttemptMetadata.ipAddress,
          emailAddress: loginAttemptMetadata.emailAddress,
          userAgent: loginAttemptMetadata.userAgent,
          requestId,
        });

        return redirectTo("/admin/prihlaseni?error=invalid_credentials");
      }

      await dependencies.releaseAdminLoginEmailReservation(rateLimit.emailReservationId);

      let token: string | null;
      try {
        token = await dependencies.createSessionToken({
          sub: authenticatedUser.id,
          email: authenticatedUser.email,
          name: authenticatedUser.name,
          role: authenticatedUser.role,
          authVersion: authenticatedUser.authVersion,
        }, async (tx) => {
          const securityEventWritten = await dependencies.writeAdminLoginAttemptLog({
            loginOutcome: "SUCCESS",
            ipAddress: loginAttemptMetadata.ipAddress,
            emailAddress: loginAttemptMetadata.emailAddress,
            userAgent: loginAttemptMetadata.userAgent,
            actorAdminUserId: authenticatedUser.id,
            requestId,
          }, tx);
          if (securityEventWritten === false) throw new AdminLoginAuditWriteError();
        });
      } catch (error) {
        if (!(error instanceof AdminLoginAuditWriteError)) throw error;
        await dependencies.reportAdminLoginAuditFailure?.(error.cause ?? error);
        return redirectTo("/admin/prihlaseni?error=temporarily_unavailable");
      }

      if (!token) {
        await dependencies.writeAdminLoginAttemptLog({
          loginOutcome: "INVALID_CREDENTIALS",
          ipAddress: loginAttemptMetadata.ipAddress,
          emailAddress: loginAttemptMetadata.emailAddress,
          userAgent: loginAttemptMetadata.userAgent,
          requestId,
        });
        return redirectTo("/admin/prihlaseni?error=invalid_credentials");
      }

      const response = redirectTo(result.data.next ?? getAdminHomeHref(authenticatedUser.role));

      const sessionCookie = dependencies.getSessionCookie();
      response.cookies.set(sessionCookie.name, token, {
        ...sessionCookie.options,
        secure: sessionCookie.options.secure && isSecureRequest(request),
      });

      return response;
    },
  };
}
