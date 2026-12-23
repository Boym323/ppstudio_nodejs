import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { buildAbsoluteUrl } from "@/lib/http/request-origin";
import {
  getSessionCookie,
  shouldRefreshSessionToken,
  shouldRejectSessionForAbsoluteAge,
  verifySessionToken,
} from "@/lib/auth/session-token";
import { refreshAdminSessionToken } from "@/lib/auth/session";

const ADMIN_LOGIN_PATH = "/admin/prihlaseni";
const ADMIN_INVITE_PATH_PREFIX = "/admin/pozvanka";
const SESSION_COOKIE = getSessionCookie().name;

async function resolveSessionClaims(request: NextRequest) {
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  if (!token) {
    return null;
  }

  try {
    return await verifySessionToken(token);
  } catch {
    return null;
  }
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const requestId = randomUUID();
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-request-id", requestId);
  const next = () => {
    const response = NextResponse.next({ request: { headers: requestHeaders } });
    response.headers.set("x-request-id", requestId);
    return response;
  };
  const redirect = (url: URL) => {
    const response = NextResponse.redirect(url);
    response.headers.set("x-request-id", requestId);
    return response;
  };

  if (!pathname.startsWith("/admin")) {
    return next();
  }

  if (pathname === ADMIN_LOGIN_PATH) {
    return next();
  }

  if (pathname.startsWith(ADMIN_INVITE_PATH_PREFIX)) {
    return next();
  }

  const sessionClaims = await resolveSessionClaims(request);

  if (!sessionClaims) {
    const loginPath = `${ADMIN_LOGIN_PATH}?next=${encodeURIComponent(pathname)}`;
    const response = redirect(buildAbsoluteUrl(request, loginPath));
    if (request.cookies.has(SESSION_COOKIE)) {
      response.cookies.delete(SESSION_COOKIE);
    }
    return response;
  }

  const nowEpochSeconds = Math.floor(Date.now() / 1000);
  if (shouldRejectSessionForAbsoluteAge(sessionClaims, nowEpochSeconds)) {
    const loginPath = `${ADMIN_LOGIN_PATH}?next=${encodeURIComponent(pathname)}`;
    const response = redirect(buildAbsoluteUrl(request, loginPath));
    response.cookies.delete(SESSION_COOKIE);
    return response;
  }

  if (
    typeof sessionClaims.jti !== "string" ||
    !sessionClaims.jti ||
    !Number.isInteger(sessionClaims.authVersion)
  ) {
    const loginPath = `${ADMIN_LOGIN_PATH}?next=${encodeURIComponent(pathname)}`;
    const response = redirect(buildAbsoluteUrl(request, loginPath));
    response.cookies.delete(SESSION_COOKIE);
    return response;
  }

  const response = next();

  if (!shouldRefreshSessionToken(sessionClaims, nowEpochSeconds)) {
    return response;
  }

  if (
    typeof sessionClaims.sub !== "string" ||
    !sessionClaims.sub ||
    typeof sessionClaims.email !== "string" ||
    typeof sessionClaims.name !== "string" ||
    typeof sessionClaims.role !== "string"
  ) {
    const loginPath = `${ADMIN_LOGIN_PATH}?next=${encodeURIComponent(pathname)}`;
    const redirectResponse = redirect(buildAbsoluteUrl(request, loginPath));
    redirectResponse.cookies.delete(SESSION_COOKIE);
    return redirectResponse;
  }

  let refreshedToken: string | null;
  try {
    refreshedToken = await refreshAdminSessionToken(sessionClaims, nowEpochSeconds);
  } catch {
    refreshedToken = null;
  }
  if (!refreshedToken) {
    const loginPath = `${ADMIN_LOGIN_PATH}?next=${encodeURIComponent(pathname)}`;
    const redirectResponse = redirect(buildAbsoluteUrl(request, loginPath));
    redirectResponse.cookies.delete(SESSION_COOKIE);
    return redirectResponse;
  }

  const sessionCookie = getSessionCookie();
  response.cookies.set(sessionCookie.name, refreshedToken, sessionCookie.options);

  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.[^/]+$).*)"],
};
