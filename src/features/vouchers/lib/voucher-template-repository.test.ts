import assert from "node:assert/strict";
import test from "node:test";
import { VoucherTemplateDomainError } from "./voucher-template-errors";

process.env.NEXT_PUBLIC_APP_URL ??= "https://ppstudio.cz";
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:5432/ppstudio?schema=public";
process.env.ADMIN_SESSION_SECRET ??= "test-secret-value-with-at-least-32-chars";
process.env.ADMIN_OWNER_EMAIL ??= "owner@example.com";

test("repository zachová issuance filtr i sdílený typ doménové chyby", async (t) => {
  let query: Record<string, unknown> | null = null;
  t.mock.module("@/lib/prisma", {
    exports: {
      prisma: {
        voucherTemplate: {
          findMany: async (args: { where: Record<string, unknown> }) => {
            query = args.where;
            return [];
          },
          findUnique: async () => null,
        },
      },
    },
  });

  const repository = await import("./voucher-template-repository");
  await repository.listVoucherTemplatesForIssuance();

  assert.deepEqual(query, {
    status: "PUBLISHED",
    validationPolicy: "STRICT_V1",
  });
  await assert.rejects(
    () => repository.requireVoucherTemplateById("missing-template"),
    (error: unknown) => error instanceof VoucherTemplateDomainError
      && error.name === "VoucherTemplateDomainError"
      && error.code === "NOT_FOUND",
  );
});
