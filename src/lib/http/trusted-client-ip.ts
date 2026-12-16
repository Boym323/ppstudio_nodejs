import { isIP } from "node:net";

/** Produkce vyžaduje důvěryhodnou proxy identitu; izolované CI/dev ji nemusí mít. */
export function shouldRequireTrustedClientIp() {
  const ciOverride = process.env.CI === "true" && process.env.RATE_LIMIT_REQUIRE_TRUSTED_CLIENT_IP === "false";
  return process.env.NODE_ENV === "production" && !ciOverride;
}

/**
 * Reads the client address supplied by the reverse proxy. The application must
 * only be reachable through that proxy, which overwrites X-Real-IP.
 */
export function getTrustedClientIp(requestHeaders: Headers) {
  const realIp = requestHeaders.get("x-real-ip")?.trim();
  if (!realIp) return undefined;

  const ipVersion = isIP(realIp);
  if (ipVersion === 4) {
    return realIp.split(".").map((part) => String(Number(part))).join(".");
  }
  if (ipVersion !== 6) return undefined;

  try {
    return new URL(`http://[${realIp}]/`).hostname.slice(1, -1).toLowerCase();
  } catch {
    return undefined;
  }
}
