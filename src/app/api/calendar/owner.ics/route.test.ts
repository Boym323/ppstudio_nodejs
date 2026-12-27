import assert from "node:assert/strict";
import test from "node:test";

import { NextRequest } from "next/server";

process.env.NEXT_PUBLIC_APP_URL ??= "https://example.test";
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:5432/ppstudio?schema=public";
process.env.ADMIN_SESSION_SECRET ??= "test-secret-value-with-at-least-32-chars";
process.env.ADMIN_OWNER_EMAIL ??= "owner@example.test";

test("ICS odpovědi zakazují předání tokenové URL v referreru", async (t) => {
  let valid = false;
  t.mock.module("@/features/calendar/lib/calendar-feed-service", { exports: {
    buildOwnerCalendarFeedIcs: async () => "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n",
    validateCalendarFeedRequestToken: async () => valid ? { id: "synthetic-feed" } : null,
  } });
  const { GET } = await import("./route");

  const unauthorized = await GET(new NextRequest("https://example.test/api/calendar/owner.ics?token=synthetic-token"));
  assert.equal(unauthorized.status, 404);
  assert.equal(unauthorized.headers.get("referrer-policy"), "no-referrer");
  assert.equal(unauthorized.headers.get("cache-control"), "private, no-store");

  valid = true;
  const authorized = await GET(new NextRequest("https://example.test/api/calendar/owner.ics?token=synthetic-token"));
  assert.equal(authorized.status, 200);
  assert.equal(authorized.headers.get("referrer-policy"), "no-referrer");
  assert.equal(authorized.headers.get("cache-control"), "private, no-store");
});
