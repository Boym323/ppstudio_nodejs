import { randomUUID } from "node:crypto";

const UUID_REQUEST_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function getTrustedRequestId(headers: Headers) {
  const requestId = headers.get("x-request-id")?.trim();
  return requestId && UUID_REQUEST_ID_PATTERN.test(requestId) ? requestId : undefined;
}

export function getOrCreateRequestId(headers: Headers) {
  return getTrustedRequestId(headers) ?? randomUUID();
}
