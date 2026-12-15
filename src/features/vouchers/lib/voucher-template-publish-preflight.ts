import { VoucherType } from "@/generated/prisma/client";
import { PDFDocument } from "pdf-lib";

import {
  generateResolvedVoucherBatchPrintPdf,
  generateResolvedVoucherDigitalPdf,
  generateResolvedVoucherPrintPdf,
} from "./voucher-pdf-core";
import { preflightFinalVoucherPrint, preflightVoucherTemplateMaster } from "./voucher-template-preflight";
import { type ResolvedVoucherTemplate } from "./voucher-template-repository";
import { VoucherTemplateError } from "./voucher-template-error";
import { voucherTemplateLayoutSchema } from "./voucher-template-layout";
import { VOUCHER_TEMPLATE_PUBLISH_SERVICE_NAMES } from "./voucher-template-test-data";
import { VOUCHER_VALUE_MAX_CZK } from "./voucher-value-limits";

export async function preflightVoucherTemplateForPublish(template: ResolvedVoucherTemplate) {
  const layout = voucherTemplateLayoutSchema.safeParse(template.layout);
  if (!layout.success) return { ok: false, errors: layout.error.issues.map((issue) => issue.message) };
  const master = await preflightVoucherTemplateMaster(template.masterBytes);
  if (master.errors.length) return { ok: false, errors: master.errors };
  const scenarios: Array<{ type: VoucherType; serviceName?: string }> = [];
  if (template.allowedTypes.includes(VoucherType.VALUE)) scenarios.push({ type: VoucherType.VALUE });
  if (template.allowedTypes.includes(VoucherType.SERVICE)) scenarios.push(...VOUCHER_TEMPLATE_PUBLISH_SERVICE_NAMES.map((serviceName) => ({ type: VoucherType.SERVICE, serviceName })));
  const errors: string[] = [];
  for (const scenario of scenarios) {
    const valueCzk = scenario.type === VoucherType.VALUE ? VOUCHER_VALUE_MAX_CZK : 1500;
    const voucher = { templateId: template.id, templateKey: template.key, code: "PP-2026-ABCDEF", type: scenario.type, originalValueCzk: valueCzk, remainingValueCzk: scenario.type === VoucherType.VALUE ? valueCzk : null, serviceNameSnapshot: scenario.serviceName ?? null, servicePriceSnapshotCzk: scenario.type === VoucherType.SERVICE ? 1500 : null, validUntil: new Date("2027-12-31T22:59:59.999Z") } as Parameters<typeof generateResolvedVoucherPrintPdf>[0];

    try {
      const print = await preflightFinalVoucherPrint(await generateResolvedVoucherPrintPdf(voucher, template, { failOnTextOverflow: true }), 1, { expectedVoucherCodes: [voucher.code], qrAreaMm: layout.data.qrArea });
      const digitalPdf = await PDFDocument.load(await generateResolvedVoucherDigitalPdf(voucher, template, { failOnTextOverflow: true }));
      const digitalPage = digitalPdf.getPage(0);
      if (print.errors.length) errors.push(...print.errors);
      if (!print.geometryValid) errors.push("Finální PRINT nemá očekávanou geometrii.");
      const digitalSize = digitalPage.getSize();
      if (digitalPdf.getPageCount() !== 1 || Math.abs(digitalSize.width - 210 * 72 / 25.4) > 1 || Math.abs(digitalSize.height - 99 * 72 / 25.4) > 1) errors.push("Finální DIGITAL nemá očekávanou geometrii.");
    } catch (error) {
      if (error instanceof VoucherTemplateError && error.code === "text_overflow") {
        errors.push(error.message);
        continue;
      }
      throw error;
    }
  }

  try {
    const stock = await preflightFinalVoucherPrint(await generateResolvedVoucherBatchPrintPdf({ batchNumber: "TEST-001", items: [{ code: "PP-2026-ABCDEF" }] }, template, { failOnTextOverflow: true }), 1, { expectedVoucherCodes: ["PP-2026-ABCDEF"], qrAreaMm: layout.data.qrArea });
    if (stock.errors.length) errors.push(...stock.errors);
    if (!stock.geometryValid) errors.push("Finální STOCK nemá očekávanou geometrii.");
  } catch (error) {
    if (error instanceof VoucherTemplateError && error.code === "text_overflow") errors.push(error.message);
    else throw error;
  }
  return { ok: errors.length === 0, errors };
}
