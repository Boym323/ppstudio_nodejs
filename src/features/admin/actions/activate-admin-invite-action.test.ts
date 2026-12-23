import assert from "node:assert/strict";
import { mock, test } from "node:test";

process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/ppstudio_test";
process.env.ADMIN_SESSION_SECRET ??= "test-secret-value-with-at-least-32-characters";
process.env.NEXT_PUBLIC_APP_URL ??= "https://example.com";
process.env.ADMIN_OWNER_EMAIL ??= "owner@example.com";

test("aktivace pozvánky se odmítne a audituje, pokud chybí důvěryhodná IP", async () => {
  const auditOutcomes: string[] = [];
  mock.module("next/headers", { namedExports: { headers: async () => new Headers() } });
  mock.module("@/features/admin/lib/admin-invite-token", {
    namedExports: { hashAdminInviteToken: () => { throw new Error("token must not be checked"); } },
  });
  mock.module("@/features/admin/lib/admin-invite-token-db", {
    namedExports: {
      consumeAdminInviteToken: async () => { throw new Error("invite must not be consumed"); },
      findAdminInviteTokenWithUserByHash: async () => { throw new Error("invite must not be queried"); },
    },
  });
  mock.module("@/features/admin/lib/admin-invite-activation-rate-limit", {
    namedExports: {
      getAdminInviteActivationAttemptMetadata: () => ({ ipAddress: undefined, userAgent: "synthetic-agent" }),
      consumeAdminInviteActivationRateLimit: async () => ({ allowed: false, attempts: 0, failure: "fingerprint-unavailable" }),
      writeAdminInviteActivationAttemptLog: async ({ auditOutcome }: { auditOutcome: string }) => { auditOutcomes.push(auditOutcome); },
    },
  });
  mock.module("@/lib/auth/password", {
    namedExports: { hashPassword: async () => { throw new Error("password must not be hashed"); } },
  });
  const { activateAdminInviteAction } = await import("./activate-admin-invite-action");
  const form = new FormData();
  form.set("token", "synthetic-invite-token-12345");
  form.set("password", "synthetic-safe-password");
  form.set("confirmPassword", "synthetic-safe-password");

  const result = await activateAdminInviteAction({ status: "idle" }, form);
  assert.equal(result.status, "error");
  assert.match(result.formError ?? "", /bezpečně ověřit/i);
  assert.deepEqual(auditOutcomes, ["FINGERPRINT_UNAVAILABLE"]);
});
