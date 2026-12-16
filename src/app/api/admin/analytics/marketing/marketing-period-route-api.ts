import { AdminRole } from "@/generated/prisma/browser";
import { NextResponse } from "next/server";

import { getSession } from "@/lib/auth/session";
import { getMarketingPeriodReport } from "@/lib/analytics/matomo";

const headers = { "Cache-Control": "private, no-store" };

export function createMarketingPeriodRouteApi(dependencies = { getSession, getMarketingPeriodReport }) {
  return async function GET(request: Request) {
  const session = await dependencies.getSession();
  if (!session || ![AdminRole.OWNER, AdminRole.SALON].includes(session.role)) {
    return NextResponse.json({ status: "error", message: "Přístup odepřen." }, { status: 403, headers });
  }
  const params = new URL(request.url).searchParams;
  const period = params.get("days");
  if (params.getAll("days").length !== 1 || (period !== "7" && period !== "30")) {
    return NextResponse.json({ status: "error", message: "Povoleno je období 7 nebo 30 dní." }, { status: 400, headers });
  }
  try {
    const report = await dependencies.getMarketingPeriodReport(period === "7" ? 7 : 30);
    return NextResponse.json(report, { headers });
  } catch {
    return NextResponse.json({ status: "error", message: "Historický report není dostupný." }, { status: 503, headers });
  }
  };
}
