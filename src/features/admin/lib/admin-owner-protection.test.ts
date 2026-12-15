import assert from "node:assert/strict";
import test from "node:test";

import { AdminRole } from "@/generated/prisma/browser";
import { isAdminArea } from "@/config/navigation";

test("admin scope povoluje výhradně owner nebo salon", () => {
  assert.equal(isAdminArea("owner"), true);
  assert.equal(isAdminArea("salon"), true);
  for (const invalid of ["", "OWNER", "admin", undefined, null, {}, ["salon"]]) {
    assert.equal(isAdminArea(invalid), false);
  }
});

test("ochrana posledního použitelného OWNERa pracuje jen s počtem použitelných účtů", async (t) => {
  t.mock.module("@/lib/prisma", { exports: { prisma: {} } });
  const { wouldRemoveLastActiveOwner } = await import("./admin-owner-protection");
  const mutation = {
    currentRole: AdminRole.OWNER,
    currentIsActive: true,
    nextRole: AdminRole.SALON,
    nextIsActive: true,
  };
  assert.equal(wouldRemoveLastActiveOwner({ ...mutation, activeOwnerCount: 1 }), true);
  assert.equal(wouldRemoveLastActiveOwner({ ...mutation, nextIsActive: false, activeOwnerCount: 1 }), true);
  assert.equal(wouldRemoveLastActiveOwner({ ...mutation, activeOwnerCount: 2 }), false);
});
