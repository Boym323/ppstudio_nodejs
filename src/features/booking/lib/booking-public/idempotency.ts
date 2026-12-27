import { createHash, createHmac, randomUUID } from "node:crypto";

const PUBLIC_BOOKING_OPERATION_KEY_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function createPublicBookingOperationKey() {
  return randomUUID();
}

export function isPublicBookingOperationKey(operationKey: string) {
  return PUBLIC_BOOKING_OPERATION_KEY_PATTERN.test(operationKey.trim());
}

export function resolvePublicBookingIdempotency(operationKey: string, canonicalPayload: unknown) {
  const key = operationKey.trim().toLowerCase();
  if (!isPublicBookingOperationKey(key)) return null;
  const fingerprint = createHmac("sha256", key).update(JSON.stringify(canonicalPayload)).digest("hex");
  return {
    operationKeyHash: createHash("sha256").update(key).digest("hex"),
    requestFingerprint: fingerprint,
  };
}
