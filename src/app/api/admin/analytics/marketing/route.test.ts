import assert from "node:assert/strict";
import test from "node:test";
import { AdminRole } from "@/generated/prisma/browser";

process.env.NEXT_PUBLIC_APP_NAME ??= "PP Studio";
process.env.NEXT_PUBLIC_APP_URL ??= "https://example.com";
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:5432/ppstudio?schema=public";
process.env.ADMIN_SESSION_SECRET ??= "test-secret-value-with-at-least-32-chars";
process.env.ADMIN_OWNER_EMAIL ??= "owner@example.com";
process.env.ADMIN_OWNER_PASSWORD ??= "change-me-owner";
process.env.ADMIN_STAFF_EMAIL ??= "staff@example.com";
process.env.ADMIN_STAFF_PASSWORD ??= "change-me-staff";
process.env.EMAIL_DELIVERY_MODE ??= "log";

test("historické marketingové API autorizuje a omezuje období před voláním Matomo", async () => {
  const { createMarketingPeriodRouteApi } = await import("./marketing-period-route-api");
  const { getMarketingPeriodRange } = await import("@/lib/analytics/marketing-period");
  let calls = 0;
  let authenticated = false;
  const get = createMarketingPeriodRouteApi({
    getSession: async () => authenticated ? { sub: "admin-1", role: AdminRole.OWNER, name: "Owner", email: "owner@example.com", iat: 1, exp: 999999 } : null,
    getMarketingPeriodReport: async days => {
      calls++;
      return { ...getMarketingPeriodRange("2026-12-16", days), status: "partial", totals: { label: "Celkem", rawVisits: 2, filteredVisits: 1, started: 0, timeSelected: 0, created: 0 }, campaigns: null, sources: null };
    },
  });
  const request = (query: string) => new Request("https://example.test/api/admin/analytics/marketing" + query);
  assert.equal((await get(request("?days=7"))).status, 403);
  authenticated = true;
  for (const query of ["", "?days=1", "?days=365", "?days=7&days=30", "?days=7.0"]) assert.equal((await get(request(query))).status, 400);
  assert.equal(calls, 0);
  for (const days of [7, 30]) {
    const response = await get(request("?days=" + days));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    const result = await response.json();
    assert.equal(result.days, days);
    assert.equal(result.endDate, "2026-12-15");
    assert.equal(result.status, "partial");
  }
  assert.equal(calls, 2);
});
