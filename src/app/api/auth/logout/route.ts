import { NextResponse } from "next/server";

import { getSessionCookie, revokeAdminSession, verifySessionToken } from "@/lib/auth/session";
import type { SessionTokenClaims } from "@/lib/auth/session-token";
import { buildAbsoluteUrl, isSameOriginAdminRequest } from "@/lib/http/request-origin";

export async function POST(request: Request) {
  if (!isSameOriginAdminRequest(request)) {
    return new NextResponse("Pozadavek neprosel kontrolou puvodu.", { status: 403 });
  }

  const sessionCookie = getSessionCookie();
  const rawToken = (request.headers.get("cookie") ?? "")
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${sessionCookie.name}=`))
    ?.slice(sessionCookie.name.length + 1);
  if (rawToken) {
    let claims: SessionTokenClaims | null;
    try {
      claims = await verifySessionToken(decodeURIComponent(rawToken));
    } catch {
      claims = null;
    }
    if (typeof claims?.jti === "string" && claims.jti) {
      try {
        await revokeAdminSession(claims.jti);
      } catch {
        const unavailable = new NextResponse("Relaci se nepodařilo bezpečně odhlásit.", { status: 503 });
        return unavailable;
      }
    }
  }

  const response = NextResponse.redirect(buildAbsoluteUrl(request, "/admin/prihlaseni"), 303);

  response.cookies.set(sessionCookie.name, "", {
    ...sessionCookie.options,
    maxAge: 0,
  });

  return response;
}
