import "server-only";

import { headers } from "next/headers";

import { getTrustedRequestId } from "@/lib/http/request-id";
import { getSafeErrorLogFields } from "@/lib/logging/safe-error";

/** Logs a redacted operational failure and correlates it with the response when called in a request. */
export async function logSafeServerError(
  event: string,
  error: unknown,
  context?: Record<string, string | number | boolean | null | undefined>,
) {
  let requestId: string | undefined;

  try {
    requestId = getTrustedRequestId(await headers());
  } catch {
    // Background work may not have an HTTP request context.
  }

  console.error(event, {
    ...(requestId ? { requestId } : {}),
    ...context,
    ...getSafeErrorLogFields(error),
  });
}
