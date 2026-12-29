import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";
import test from "node:test";

import { VoucherStatus, VoucherType } from "@/generated/prisma/browser";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFStream, PDFString, decodePDFRawStream, rgb } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { voucherFontRegistry } from "./voucher-font-registry";
import { defaultVoucherTemplateLayout } from "./voucher-template-defaults";
import { voucherTemplateLayoutSchema, voucherTemplateStoredLayoutSchema } from "./voucher-template-layout";
import { ensurePrintPdfMetadata, inspectIccProfile } from "./voucher-pdf-prepress";

import {
  createVoucherTemplateRegistry,
  requireVoucherTemplate,
  VoucherTemplateError,
} from "@/features/vouchers/lib/voucher-template-test-registry";

test("statické PDF fonty odpovídají webovým WOFF2 a pokrývají české znaky v obou řezech", async () => {
  const files = voucherFontRegistry["noto-sans"];
  const requiredText = "Příliš žluťoučký kůň úpěl ďábelské ódy; ČÁŘŮŽ Kč";
  const longServiceText = "Velmi dlouhý název služby – kosmetické ošetření a individuální péče";
  const pairs = [
    [files.regularLatinPath, files.regularLatinExtPath, "noto-sans-latin-400-normal.woff2", "noto-sans-latin-ext-400-normal.woff2", "NotoSans-Regular", 23598, 25675, 32251, 36582],
    [files.boldLatinPath, files.boldLatinExtPath, "noto-sans-latin-700-normal.woff2", "noto-sans-latin-ext-700-normal.woff2", "NotoSans-Bold", 24511, 25793, 34234, 36104],
  ] as const;

  for (const [latinPath, latinExtPath, latinWoff2, latinExtWoff2, expectedName, oldLatinWidth, oldLatinExtWidth, oldLongLatinWidth, oldLongLatinExtWidth] of pairs) {
    const [latinBytes, latinExtBytes, latinWebBytes, latinExtWebBytes] = await Promise.all([
      readFile(latinPath),
      readFile(latinExtPath),
      readFile(`node_modules/@fontsource/noto-sans/files/${latinWoff2}`),
      readFile(`node_modules/@fontsource/noto-sans/files/${latinExtWoff2}`),
    ]);
    assert.equal(latinBytes.toString("ascii", 0, 4), "\u0000\u0001\u0000\u0000");
    assert.equal(latinExtBytes.toString("ascii", 0, 4), "\u0000\u0001\u0000\u0000");
    const latin = fontkit.create(latinBytes);
    const latinExt = fontkit.create(latinExtBytes);
    const latinWeb = fontkit.create(latinWebBytes);
    const latinExtWeb = fontkit.create(latinExtWebBytes);
    const expectedStyle = expectedName === "NotoSans-Bold" ? "Bold" : "Regular";
    const expectedWeight = expectedStyle === "Bold" ? 700 : 400;
    for (const [font, bytes] of [[latin, latinBytes], [latinExt, latinExtBytes]] as const) {
      assert.equal(font.postscriptName, expectedName);
      assert.equal(font.familyName, "Noto Sans");
      assert.equal(font.subfamilyName, expectedStyle);
      assert.equal(font.fullName, `Noto Sans ${expectedStyle}`);
      assertFontNameMetadata(bytes, expectedStyle);
      const os2 = font["OS/2"] as typeof font["OS/2"] & { usWeightClass?: number; fsSelection?: { bold?: boolean; regular?: boolean; useTypoMetrics?: boolean; wws?: boolean } };
      assert.equal(os2.usWeightClass, expectedWeight);
      assert.equal(os2.fsSelection?.bold, expectedWeight === 700);
      assert.equal(os2.fsSelection?.regular, expectedWeight === 400);
      assert.equal(os2.fsSelection?.useTypoMetrics, true);
      assert.deepEqual(Object.entries(os2.fsSelection ?? {}).filter(([, enabled]) => enabled).map(([flag]) => flag).sort(), [expectedWeight === 700 ? "bold" : "regular", "useTypoMetrics"]);
      const headOffset = readSfntTableOffset(bytes, "head");
      assert.equal(bytes.readUInt16BE(headOffset + 44), expectedWeight === 700 ? 1 : 0);
    }
    assert.equal(latin.postscriptName, expectedName);
    assert.equal(latinExt.postscriptName, expectedName);
    assert.equal(latin.unitsPerEm, latinWeb.unitsPerEm);
    assert.equal(latinExt.unitsPerEm, latinExtWeb.unitsPerEm);
    assert.equal(latin.layout(requiredText).advanceWidth, latinWeb.layout(requiredText).advanceWidth);
    assert.equal(latinExt.layout(requiredText).advanceWidth, latinExtWeb.layout(requiredText).advanceWidth);
    assert.equal(latin.layout(requiredText).advanceWidth, oldLatinWidth);
    assert.equal(latinExt.layout(requiredText).advanceWidth, oldLatinExtWidth);
    assert.equal(latin.layout(longServiceText).advanceWidth, oldLongLatinWidth);
    assert.equal(latinExt.layout(longServiceText).advanceWidth, oldLongLatinExtWidth);
    assert.equal(latin.layout(longServiceText).advanceWidth, latinWeb.layout(longServiceText).advanceWidth);
    assert.equal(latinExt.layout(longServiceText).advanceWidth, latinExtWeb.layout(longServiceText).advanceWidth);
    const coverage = new Set([...latin.characterSet, ...latinExt.characterSet]);
    for (const character of requiredText) assert.ok(coverage.has(character.codePointAt(0) ?? 0), `Chybí znak ${character}`);
  }
});

test("neplatná nebo poškozená TrueType data fontu jsou odmítnuta", async () => {
  const { VoucherFontAssetError, readVoucherFontBytes, validateVoucherFontBytes } = await import("./voucher-pdf-core");
  assert.throws(() => validateVoucherFontBytes(Buffer.from("not a font"), "NotoSans-Regular", 400), VoucherFontAssetError);
  await assert.rejects(() => readVoucherFontBytes("/missing/ppstudio-voucher-font.ttf", "NotoSans-Regular", 400), VoucherFontAssetError);
  const files = voucherFontRegistry["noto-sans"];
  const mismatchedBold = await readFile(files.boldLatinPath);
  assert.throws(() => validateVoucherFontBytes(mismatchedBold, "NotoSans-Regular", 700), VoucherFontAssetError);
  const mismatchedRegular = await readFile(files.regularLatinPath);
  assert.throws(() => validateVoucherFontBytes(mismatchedRegular, "NotoSans-Bold", 400), VoucherFontAssetError);
});

test("PDF ToUnicode přesně extrahuje českou diakritiku v Regular i Bold", async () => {
  const { generateResolvedVoucherPrintPdf } = await import("./voucher-pdf-core");
  const text = "ÁČĎÉĚÍŇÓŘŠŤÚŮÝŽ áčďéěíňóřšťúůýž Kč";
  const masterBytes = await readFile("src/features/vouchers/bootstrap-assets/classic-v1.pdf");
  const baseLayout = structuredClone(defaultVoucherTemplateLayout);
  baseLayout.serviceArea.widthMm = 150;
  baseLayout.serviceArea.typography.preferredFontSizePt = 16;
  baseLayout.serviceArea.typography.minFontSizePt = 8;
  baseLayout.serviceArea.maxLines = 2;
  const template = {
    id: "font-unicode",
    key: "font-unicode-v1",
    label: "Ověření ToUnicode",
    status: "PUBLISHED" as const,
    allowedTypes: [VoucherType.SERVICE],
    layout: baseLayout,
    masterSha256: createHash("sha256").update(masterBytes).digest("hex"),
    masterBytes,
  };

  for (const fontWeight of ["regular", "bold"] as const) {
    const layout = structuredClone(baseLayout);
    layout.serviceArea.typography.fontWeight = fontWeight;
    const bytes = await generateResolvedVoucherPrintPdf(buildVoucherFixture({
      type: VoucherType.SERVICE,
      serviceNameSnapshot: text,
      servicePriceSnapshotCzk: 1500,
    }), { ...template, layout });
    const loadingTask = getDocument({ data: bytes, standardFontDataUrl: `${process.cwd()}/node_modules/pdfjs-dist/standard_fonts/` });
    const document = await loadingTask.promise;
    try {
      const page = await document.getPage(1);
      const content = await page.getTextContent();
      const extracted = content.items.map((item) => "str" in item ? item.str : "").join("");
      assert.ok(extracted.includes(text), `${fontWeight}: ${extracted}`);
    } finally {
      await loadingTask.destroy();
    }
  }
});

process.env.NEXT_PUBLIC_APP_NAME ??= "PP Studio";
process.env.NEXT_PUBLIC_APP_URL ??= "https://ppstudio.cz";
process.env.NEXT_PUBLIC_SITE_DOMAIN ??= "ppstudio.cz";
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:5432/ppstudio?schema=public";
process.env.ADMIN_SESSION_SECRET ??= "test-secret-value-with-at-least-32-chars";
process.env.ADMIN_OWNER_EMAIL ??= "owner@example.com";
process.env.ADMIN_OWNER_PASSWORD ??= "change-me-owner";
process.env.ADMIN_STAFF_EMAIL ??= "staff@example.com";
process.env.ADMIN_STAFF_PASSWORD ??= "change-me-staff";
process.env.EMAIL_DELIVERY_MODE ??= "log";

// TEST ONLY: minimal deterministic ICC v4 CMYK header for structural tests.
function makeTestCmykIccProfile() {
  const bytes = Buffer.alloc(128);
  bytes.writeUInt32BE(bytes.length, 0);
  bytes[8] = 0x43;
  bytes.write("prtr", 12, "ascii");
  bytes.write("CMYK", 16, "ascii");
  bytes.write("XYZ ", 20, "ascii");
  bytes.write("acsp", 36, "ascii");
  return bytes;
}

test("ICC profile version čte major z byte 8 a minor/bugfix z byte 9", () => {
  for (const [header, expected] of [
    [[0x02, 0x40, 0x00, 0x00], "2.4.0"],
    [[0x04, 0x20, 0x00, 0x00], "4.2.0"],
    [[0x04, 0x30, 0x00, 0x00], "4.3.0"],
  ] as const) {
    const profile = makeTestCmykIccProfile();
    profile.set(header, 8);
    assert.equal(inspectIccProfile(profile).version, expected);
  }
});

async function makeStrictMaster(masterBytes: Buffer) {
  const pdf = await PDFDocument.load(masterBytes, { updateMetadata: false });
  const profileRef = pdf.context.register(pdf.context.stream(makeTestCmykIccProfile(), { N: 4 }));
  const outputIntent = pdf.context.obj({
    Type: "OutputIntent",
    S: "GTS_PDFX",
    OutputConditionIdentifier: PDFString.of("sRGB IEC61966-2.1 (test fixture)"),
    Info: PDFString.of("Test fixture ICC profile"),
    DestOutputProfile: profileRef,
  });
  pdf.catalog.set(PDFName.of("OutputIntents"), pdf.context.obj([pdf.context.register(outputIntent)]));
  ensurePrintPdfMetadata(pdf);
  return Buffer.from(await pdf.save());
}

test("classic-v1 master existuje ve správné cestě", async () => {
  await access("src/features/vouchers/bootstrap-assets/classic-v1.pdf");
});

test("výchozí VALUE layout projde strict schematem a finálním publish preflightem", async () => {
  const masterBytes = await makeStrictMaster(await readFile("src/features/vouchers/bootstrap-assets/classic-v1.pdf"));
  const { preflightVoucherTemplateForPublish } = await import("./voucher-template-publish-preflight");
  const layout = voucherTemplateLayoutSchema.parse(defaultVoucherTemplateLayout);
  const template = {
    id: "classic-test", key: "classic-v1", label: "Klasický", status: "DRAFT",
    allowedTypes: [VoucherType.VALUE, VoucherType.SERVICE], layout,
    masterSha256: createHash("sha256").update(masterBytes).digest("hex"), masterBytes,
  } as const;
  const result = await preflightVoucherTemplateForPublish({ ...template, allowedTypes: [...template.allowedTypes] });
  assert.deepEqual(result, { ok: true, errors: [] });
  const invalidLayout = { ...layout, serviceArea: { ...layout.serviceArea, typography: { ...layout.serviceArea.typography, lineHeightMm: 0.1 } } };
  const invalid = await preflightVoucherTemplateForPublish({ ...template, allowedTypes: [...template.allowedTypes], layout: invalidLayout });
  assert.equal(invalid.ok, false);
  assert.match(invalid.errors.join(" "), /Řádkování/);
});

test("publish preflight odmítne strict master bez OutputIntentu", async () => {
  const masterBytes = await readFile("src/features/vouchers/bootstrap-assets/classic-v1.pdf");
  const { preflightVoucherTemplateForPublish } = await import("./voucher-template-publish-preflight");
  const template = {
    id: "missing-prepress",
    key: "missing-prepress-v1",
    label: "Bez prepress metadat",
    status: "DRAFT" as const,
    allowedTypes: [VoucherType.VALUE],
    layout: voucherTemplateLayoutSchema.parse(defaultVoucherTemplateLayout),
    masterSha256: createHash("sha256").update(masterBytes).digest("hex"),
    masterBytes,
  };

  const result = await preflightVoucherTemplateForPublish({ ...template, allowedTypes: [...template.allowedTypes] });

  assert.equal(result.ok, false);
  assert.match(result.errors.join(" "), /OutputIntent/);
});

test("strict runtime PRINT nevrátí PDF bez prepress kontraktu", async () => {
  const { generateResolvedVoucherPrintPdf } = await import("./voucher-pdf-core");
  const masterBytes = await readFile("src/features/vouchers/bootstrap-assets/classic-v1.pdf");
  const template = {
    id: "strict-runtime-invalid",
    key: "strict-runtime-invalid-v1",
    label: "Neplatný runtime master",
    status: "PUBLISHED" as const,
    allowedTypes: [VoucherType.VALUE],
    layout: defaultVoucherTemplateLayout,
    masterSha256: "test",
    masterBytes,
  };

  await assert.rejects(
    () => generateResolvedVoucherPrintPdf(buildVoucherFixture(), template, { requirePrepress: true }),
    (error: unknown) => error instanceof VoucherTemplateError && error.code === "invalid_print_pdf",
  );
});

test("publish preflight odmítne VALUE oblast, která zvládne 1 500 Kč, ale ne maximum", async () => {
  const masterBytes = await makeStrictMaster(await readFile("src/features/vouchers/bootstrap-assets/classic-v1.pdf"));
  const { preflightVoucherTemplateForPublish } = await import("./voucher-template-publish-preflight");
  const layout = voucherTemplateLayoutSchema.parse({
    ...defaultVoucherTemplateLayout,
    valueArea: { ...defaultVoucherTemplateLayout.valueArea, widthMm: 27 },
  });
  const template = {
    id: "narrow-value-test", key: "narrow-value-v1", label: "Úzká", status: "DRAFT",
    allowedTypes: [VoucherType.VALUE], layout,
    masterSha256: createHash("sha256").update(masterBytes).digest("hex"), masterBytes,
  } as const;

  const result = await preflightVoucherTemplateForPublish({ ...template, allowedTypes: [...template.allowedTypes] });

  assert.equal(result.ok, false);
  assert.match(result.errors.join(" "), /Hodnota/);

  const { generateResolvedVoucherPrintPdf } = await import("./voucher-pdf-core");
  await assert.rejects(
    () => generateResolvedVoucherPrintPdf(
      buildVoucherFixture({ originalValueCzk: 100_000, remainingValueCzk: 100_000 }),
      { ...template, allowedTypes: [...template.allowedTypes] },
    ),
    /Dynamický text se nevejde do oblasti „Hodnota“/,
  );
});

test("historický úzký VALUE layout renderuje celou částku zmenšeným písmem", async () => {
  const masterBytes = await readFile("src/features/vouchers/bootstrap-assets/classic-v1.pdf");
  const { generateResolvedVoucherPrintPdf } = await import("./voucher-pdf-core");
  const layout = voucherTemplateStoredLayoutSchema.parse({
    ...defaultVoucherTemplateLayout,
    valueArea: { ...defaultVoucherTemplateLayout.valueArea, widthMm: 27 },
  });
  const template = {
    id: "old-narrow-value", key: "classic-v1-old", label: "Historická", status: "INACTIVE" as const,
    allowedTypes: [VoucherType.VALUE], layout,
    masterSha256: createHash("sha256").update(masterBytes).digest("hex"), masterBytes,
  };
  await assert.rejects(
    () => generateResolvedVoucherPrintPdf(buildVoucherFixture({ originalValueCzk: 100_000, remainingValueCzk: 100_000 }), template),
    /Dynamický text se nevejde do oblasti „Hodnota“/,
  );
  const rendered = await generateResolvedVoucherPrintPdf(
    buildVoucherFixture({ originalValueCzk: 100_000, remainingValueCzk: 100_000 }),
    template,
    { renderMode: "HISTORICAL" },
  );
  assert.equal((await PDFDocument.load(rendered)).getPageCount(), 1);
});

test("historická šablona s malým QR zůstává renderovatelná", async () => {
  const masterBytes = await readFile("src/features/vouchers/bootstrap-assets/classic-v1.pdf");
  const { generateResolvedVoucherPrintPdf } = await import("./voucher-pdf-core");
  const historicalLayout = voucherTemplateStoredLayoutSchema.parse({
    ...defaultVoucherTemplateLayout,
    qrArea: { ...defaultVoucherTemplateLayout.qrArea, widthMm: 5, heightMm: 5 },
  });
  assert.equal(voucherTemplateLayoutSchema.safeParse(historicalLayout).success, false);
  const pdf = await generateResolvedVoucherPrintPdf(buildVoucherFixture(), {
    id: "classic-test", key: "classic-v1", label: "Klasický", status: "INACTIVE",
    allowedTypes: [VoucherType.VALUE], layout: historicalLayout,
    masterSha256: createHash("sha256").update(masterBytes).digest("hex"), masterBytes,
  });
  assert.equal((await PDFDocument.load(pdf)).getPageCount(), 1);
});

test("overlay data obsahují českou VALUE částku a verification URL", async () => {
  const { buildVoucherPdfOverlayData } = await import("./voucher-pdf-test-renderers");
  const data = buildVoucherPdfOverlayData(
    buildVoucherFixture({
      originalValueCzk: 1500,
      servicePriceSnapshotCzk: null,
      serviceNameSnapshot: null,
    }),
  );

  assert.equal(data.templateKey, "classic-v1");
  assert.match(data.value, /1\s500/);
  assert.match(data.value, /Kč/);
  assert.equal(data.validUntil, "16. 9. 2027");
  assert.equal(data.code, "PP-2026-A7K9X2");
  assert.equal(data.verificationUrl, "https://ppstudio.cz/vouchery/overeni?code=PP-2026-A7K9X2");
});

test("overlay data používají snapshot SERVICE názvu včetně diakritiky", async () => {
  const { buildVoucherPdfOverlayData } = await import("./voucher-pdf-test-renderers");
  const data = buildVoucherPdfOverlayData(
    buildVoucherFixture({
      type: VoucherType.SERVICE,
      originalValueCzk: null,
      remainingValueCzk: null,
      serviceNameSnapshot: "Korejský Lashlifting",
      servicePriceSnapshotCzk: 1500,
    }),
  );

  assert.equal(data.value, "Korejský Lashlifting");
});

test("dlouhý název služby se vejde do dvou řádků a při overflowu dostane ellipsis", async () => {
  const { fitVoucherTextToArea } = await import("./voucher-text-fit");
  const measure = (value: string, size: number) => Array.from(value).length * size * 0.1;
  const area = {
    yMm: 10,
    widthMm: 20,
    heightMm: 12,
    baselineMm: 12,
    maxLines: 2,
    typography: { preferredFontSizePt: 14.5, minFontSizePt: 8.5, lineHeightMm: 4 },
  };

  const normal = fitVoucherTextToArea("Lash lifting", area, measure, 1);
  const long = fitVoucherTextToArea("Velmi dlouhá služba s českou diakritikou pro výrazné prodloužení řas a relaxační péči", area, measure, 1);
  const extreme = fitVoucherTextToArea("SuperdlouhéSlovoBezMezerKteréSeMusíBezpečněZkrátit", area, measure, 1);

  assert.equal(normal.overflowed, false);
  assert.equal(long.overflowed, true);
  assert.equal(extreme.overflowed, true);
  assert.ok(long.fontSizePt >= 8.5);
  assert.ok(extreme.fontSizePt >= 8.5);
  assert.ok(long.lines.length <= 2);
  assert.ok(extreme.lines.length <= 2);
  assert.match(long.lines.at(-1) ?? "", /…$/);
  assert.match(extreme.lines.at(-1) ?? "", /…$/);
});

test("PRINT renderer zvládne běžné, dlouhé, extrémní i diakritické SERVICE názvy", async () => {
  const { generateVoucherPrintPdf } = await import("./voucher-pdf-test-renderers");
  const names = [
    "Lash lifting",
    "Velmi dlouhá služba pro výrazné prodloužení řas",
    "SuperdlouhéSlovoBezMezerKteréSeMusíBezpečněZkrátit",
    "Korejský lifting řas a úprava obočí",
  ];

  for (const serviceNameSnapshot of names) {
    const bytes = await generateVoucherPrintPdf(buildVoucherFixture({
      type: VoucherType.SERVICE,
      originalValueCzk: null,
      remainingValueCzk: null,
      serviceNameSnapshot,
      servicePriceSnapshotCzk: 1590,
    }));

    const pdf = await PDFDocument.load(bytes);
    assert.equal(pdf.getPageCount(), 1);
  }
});

test("strict render odmítne layout, který by dynamický text musel oříznout", async () => {
  const { generateVoucherPrintPdf } = await import("./voucher-pdf-test-renderers");
  const classic = requireVoucherTemplate("classic-v1");
  const overflowTemplate = {
    ...classic,
    allowedTypes: [...classic.allowedTypes],
    key: "overflow-v1",
    layout: {
      ...classic.layout,
      serviceArea: {
        ...classic.layout.serviceArea,
        widthMm: 24,
        heightMm: 2,
        maxLines: 1,
      },
    },
  };
  const registry = createVoucherTemplateRegistry([classic, overflowTemplate]);

  await assert.rejects(
    () => generateVoucherPrintPdf(
      buildVoucherFixture({
        templateKey: overflowTemplate.key,
        type: VoucherType.SERVICE,
        originalValueCzk: null,
        remainingValueCzk: null,
        serviceNameSnapshot: "Velmi dlouhý název služby pro kontrolu preflightu",
        servicePriceSnapshotCzk: 1500,
      }),
      { registry, failOnTextOverflow: true },
    ),
    (error: unknown) => error instanceof VoucherTemplateError && error.code === "text_overflow",
  );
});

test("VALUE 1 500 Kč projde ve výchozí oblasti, příliš úzká i hraniční baseline dál vrací text_overflow", async () => {
  const { generateResolvedVoucherPrintPdf } = await import("./voucher-pdf-core");
  const template = {
    id: "value-fit-test", key: "value-fit-test", label: "VALUE fit", status: "DRAFT" as const,
    allowedTypes: [VoucherType.VALUE], layout: structuredClone(defaultVoucherTemplateLayout),
    masterSha256: "test", masterBytes: await readFile("src/features/vouchers/bootstrap-assets/classic-v1.pdf"),
  };
  const voucher = buildVoucherFixture({ originalValueCzk: 1500, remainingValueCzk: 1500 });
  const before = structuredClone(template.layout);
  const pdf = await generateResolvedVoucherPrintPdf(voucher, template, { failOnTextOverflow: true });
  assert.equal((await PDFDocument.load(pdf)).getPageCount(), 1);
  assert.deepEqual(template.layout, before);
  for (const patch of [
    { widthMm: 4 },
    { baselineMm: template.layout.valueArea.yMm },
    { baselineMm: template.layout.valueArea.yMm + template.layout.valueArea.heightMm },
  ]) {
    await assert.rejects(
      () => generateResolvedVoucherPrintPdf(voucher, { ...template, layout: { ...template.layout, valueArea: { ...template.layout.valueArea, ...patch } } }, { failOnTextOverflow: true }),
      (error: unknown) => error instanceof VoucherTemplateError && error.code === "text_overflow" && error.message.includes("„Hodnota“"),
    );
  }
});

test("overlay ignoruje osobní a interní voucherová pole", async () => {
  const { buildVoucherPdfOverlayData } = await import("./voucher-pdf-test-renderers");
  const data = buildVoucherPdfOverlayData(buildVoucherFixture());

  assert.doesNotMatch(JSON.stringify(data), /Marie Kupující|Obdarovaná|Soukromé věnování|Neveřejná poznámka/);
});

test("neznámý templateKey se při renderu odmítne bez fallbacku", async () => {
  const { generateVoucherPrintPdf } = await import("./voucher-pdf-test-renderers");

  await assert.rejects(
    () => generateVoucherPrintPdf(buildVoucherFixture({ templateKey: "classic-v2" })),
    /template "classic-v2" is not registered/i,
  );
});

test("generuje PRINT PDF přes master s bleedem a TrimBoxem", async () => {
  const { generateVoucherPrintPdf, mm } = await import("./voucher-pdf-test-renderers");
  const pdfBytes = await generateVoucherPrintPdf(buildVoucherFixture());
  const pdf = await PDFDocument.load(pdfBytes);
  const page = pdf.getPage(0);

  assert.equal(pdf.getPageCount(), 1);
  assert.deepEqual(roundBox(page.getSize()), roundBox({ width: mm(216), height: mm(105) }));
  assert.deepEqual(roundBox(page.getBleedBox()), roundBox({ x: 0, y: 0, width: mm(216), height: mm(105) }));
  assert.deepEqual(roundBox(page.getTrimBox()), roundBox({ x: mm(3), y: mm(3), width: mm(210), height: mm(99) }));
  const content = getPageOverlayContent(page).toString("latin1");
  assert.match(content, /\bk\s/);
  assert.doesNotMatch(content, /\brg\s/);
  assert.equal(Buffer.from(pdfBytes).subarray(0, 4).toString("utf8"), "%PDF");
});

test("odmítne master s rozměrem odlišným od layoutu šablony", async () => {
  const { generateVoucherPrintPdf } = await import("./voucher-pdf-test-renderers");
  const classic = requireVoucherTemplate("classic-v1");
  const invalidSizeTemplate = {
    ...classic,
    key: "invalid-size-v1",
    layout: {
      ...classic.layout,
      printPage: { widthMm: 215, heightMm: 105 },
    },
  };
  const registry = createVoucherTemplateRegistry([invalidSizeTemplate]);

  await assert.rejects(
    () => generateVoucherPrintPdf(buildVoucherFixture({ templateKey: invalidSizeTemplate.key }), { registry }),
    (error: unknown) => {
      assert.ok(error instanceof VoucherTemplateError);
      assert.equal(error.code, "invalid_master_page_size");
      assert.match(error.message, /invalid-size-v1/);
      assert.match(error.message, /Expected 215 × 105 mm, got 216 × 105 mm/);
      return true;
    },
  );
});

test("generuje DIGITAL PDF vektorovým ořezem PRINT varianty", async () => {
  const { generateVoucherDigitalPdf, mm } = await import("./voucher-pdf-test-renderers");
  const pdfBytes = await generateVoucherDigitalPdf(buildVoucherFixture());
  const pdf = await PDFDocument.load(pdfBytes);
  const page = pdf.getPage(0);

  assert.equal(pdf.getPageCount(), 1);
  assert.deepEqual(roundBox(page.getSize()), roundBox({ width: mm(210), height: mm(99) }));
  assert.deepEqual(roundBox(page.getTrimBox()), roundBox({ x: 0, y: 0, width: mm(210), height: mm(99) }));
  assert.deepEqual(roundBox(page.getCropBox()), roundBox({ x: 0, y: 0, width: mm(210), height: mm(99) }));
  assert.equal(Buffer.from(pdfBytes).subarray(0, 4).toString("utf8"), "%PDF");
});

test("historický voucher po backfillu má PRINT, DIGITAL i e-mailovou přílohu", async () => {
  const { generateVoucherPrintPdf, generateVoucherDigitalPdf } = await import("./voucher-pdf-test-renderers");
  const { buildVoucherEmailTemplate } = await import("./voucher-email-template");
  const voucher = buildVoucherFixture({ templateId: "classic-template" });
  const printPdf = await generateVoucherPrintPdf(voucher);
  const digitalPdf = await generateVoucherDigitalPdf(voucher);
  const email = await buildVoucherEmailTemplate({
    subject: "Dárkový poukaz PP Studio",
    voucher,
    salon: { name: "PP Studio", addressLine: "Sadová 2, Zlín", phone: "+420 732 856 036", email: "info@ppstudio.cz" },
    verificationUrl: "https://ppstudio.cz/vouchery/overeni?code=PP-2026-A7K9X2",
    pdfFilename: "voucher-PP-2026-A7K9X2.pdf",
    pdfBytes: digitalPdf,
  });

  assert.equal((await PDFDocument.load(printPdf)).getPageCount(), 1);
  assert.equal((await PDFDocument.load(digitalPdf)).getPageCount(), 1);
  assert.equal(email.attachments[0]?.contentType, "application/pdf");
  assert.equal(Buffer.from(email.attachments[0]?.content ?? []).subarray(0, 4).toString("utf8"), "%PDF");
});

test("renderer používá layout druhé template včetně QR a validity souřadnic", async () => {
  const { generateVoucherPrintPdf, mm } = await import("./voucher-pdf-test-renderers");
  const classic = requireVoucherTemplate("classic-v1");
  const mockTemplate = {
    ...classic,
    key: "test-template-v1",
    label: "Testovací",
    layout: {
      ...classic.layout,
      validityArea: { ...classic.layout.validityArea, xMm: 24, baselineMm: 20 },
      qrArea: { ...classic.layout.qrArea, xMm: 160, yMm: 12, widthMm: 20, heightMm: 20 },
    },
  };
  const registry = createVoucherTemplateRegistry([classic, mockTemplate]);
  const pdfBytes = await generateVoucherPrintPdf(
    buildVoucherFixture({ templateKey: "test-template-v1" }),
    { registry },
  );
  const pdf = await PDFDocument.load(pdfBytes);
  const page = pdf.getPage(0);
  const content = new TextDecoder().decode(getPageOverlayContent(page));

  assert.ok([...content.matchAll(/1 0 0 1 ([\d.]+) ([\d.]+) cm/g)].some((match) =>
    Math.abs(Number(match[1]) - mm(160.5)) < 0.000001
    && Math.abs(Number(match[2]) - mm(12.5)) < 0.000001));
  assert.match(content, new RegExp(`1 0 0 1 [\\d.]+ ${pdfNumber(mm(20))}\\d* Tm`));
});

test("historickou inactive template lze renderovat, ale není aktivní pro nové vouchery", async () => {
  const { generateVoucherDigitalPdf } = await import("./voucher-pdf-test-renderers");
  const classic = requireVoucherTemplate("classic-v1");
  const inactiveTemplate = { ...classic, key: "test-template-inactive-v1", activeForNewVouchers: false };
  const registry = createVoucherTemplateRegistry([classic, inactiveTemplate]);

  assert.equal(registry.getActiveForNewVouchers().some((template) => template.key === inactiveTemplate.key), false);
  const pdfBytes = await generateVoucherDigitalPdf(
    buildVoucherFixture({ templateKey: inactiveTemplate.key }),
    { registry },
  );

  assert.equal((await PDFDocument.load(pdfBytes)).getPageCount(), 1);
});

test("tiskové PDF zachová rám masteru na všech čtyřech hranách QR oblasti", async () => {
  const { generateResolvedVoucherPrintPdf, mm } = await import("./voucher-pdf-core");
  const { renderVoucherTemplatePreview } = await import("./voucher-template-preview");
  const { default: sharp } = await import("sharp");
  const master = await PDFDocument.create();
  const page = master.addPage([mm(216), mm(105)]);
  const area = defaultVoucherTemplateLayout.qrArea;
  page.drawRectangle({
    x: mm(area.xMm), y: mm(area.yMm), width: mm(area.widthMm), height: mm(area.heightMm),
    color: rgb(0.8, 0.8, 0.8), borderColor: rgb(1, 0, 0), borderWidth: mm(0.5),
  });
  const pdf = await generateResolvedVoucherPrintPdf(buildVoucherFixture(), {
    ...requireVoucherTemplate("classic-v1"), id: "qr-frame-test", status: "PUBLISHED", masterSha256: "test", allowedTypes: [...requireVoucherTemplate("classic-v1").allowedTypes], layout: defaultVoucherTemplateLayout,
    masterBytes: Buffer.from(await master.save()),
  } as Parameters<typeof generateResolvedVoucherPrintPdf>[1]);
  const { data, info } = await sharp(await renderVoucherTemplatePreview(Buffer.from(pdf))).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const pixel = (xMm: number, yMm: number) => {
    const x = Math.round(mm(xMm) * 3);
    const y = Math.round(mm(105 - yMm) * 3);
    const offset = (y * info.width + x) * info.channels;
    return [...data.subarray(offset, offset + 3)];
  };
  const centerX = area.xMm + area.widthMm / 2;
  const centerY = area.yMm + area.heightMm / 2;
  for (const [x, y] of [[area.xMm, centerY], [area.xMm + area.widthMm, centerY], [centerX, area.yMm], [centerX, area.yMm + area.heightMm]]) {
    assert.deepEqual(pixel(x, y), [255, 0, 0], "Bílý podklad QR nesmí přepsat linku masteru.");
  }
  assert.deepEqual(pixel(area.xMm + 1, centerY), [255, 255, 255], "QR zachová bílou ochrannou zónu.");
});

test("předtištěná stránka vykreslí pouze kód a QR a batch PDF má jednu stránku na kus", async () => {
  const { generateVoucherBatchPrintPdf, generateVoucherStockPrintPage, mm } = await import("./voucher-pdf-test-renderers");
  const items = [
    { code: "PP-2026-STOCK1" },
    { code: "PP-2026-STOCK2" },
    { code: "PP-2026-STOCK3" },
  ];
  const pageBytes = await generateVoucherStockPrintPage({ templateKey: "classic-v1", code: items[0].code });
  const pagePdf = await PDFDocument.load(pageBytes);
  const batchBytes = await generateVoucherBatchPrintPdf({ batchNumber: "2026-001", templateKey: "classic-v1", items });
  const batchPdf = await PDFDocument.load(batchBytes);

  assert.equal(pagePdf.getPageCount(), 1);
  assert.deepEqual(roundBox(pagePdf.getPage(0).getSize()), roundBox({ width: mm(216), height: mm(105) }));
  assert.equal(batchPdf.getPageCount(), 3);
  assert.deepEqual(roundBox(batchPdf.getPage(1).getTrimBox()), roundBox({ x: mm(3), y: mm(3), width: mm(210), height: mm(99) }));
  assert.notDeepEqual(getPageOverlayContent(batchPdf.getPage(0)), getPageOverlayContent(batchPdf.getPage(1)));
});

test("strict PRINT a STOCK zachovají OutputIntent, XMP a sdílený ICC profil", async () => {
  const { generateResolvedVoucherBatchPrintPdf, generateResolvedVoucherPrintPdf, mm } = await import("./voucher-pdf-core");
  const { preflightFinalVoucherPrint } = await import("./voucher-template-preflight");
  const master = await PDFDocument.load(await readFile("src/features/vouchers/bootstrap-assets/classic-v1.pdf"));
  master.getPage(0).setMediaBox(0, 0, mm(216.06), mm(105.06));
  const masterBytes = await makeStrictMaster(Buffer.from(await master.save()));
  const template = {
    ...requireVoucherTemplate("classic-v1"),
    id: "strict-prepress-test",
    status: "PUBLISHED",
    masterSha256: "test",
    allowedTypes: [...requireVoucherTemplate("classic-v1").allowedTypes],
    layout: defaultVoucherTemplateLayout,
    masterBytes,
  } as unknown as Parameters<typeof generateResolvedVoucherPrintPdf>[1];
  const print = await generateResolvedVoucherPrintPdf(buildVoucherFixture(), template);
  const printPreflight = await preflightFinalVoucherPrint(print, 1);
  assert.deepEqual(printPreflight.errors, []);
  assert.equal(printPreflight.pdfVersion, "1.7");
  assert.equal(printPreflight.pdfXVerification, "STRUCTURALLY_VALIDATED");
  assert.equal(printPreflight.outputConditionIdentifier, "sRGB IEC61966-2.1 (test fixture)");

  const missingFontPdf = await PDFDocument.load(print, { updateMetadata: false });
  for (const [, object] of missingFontPdf.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFDict) || object.lookupMaybe(PDFName.of("Type"), PDFName)?.asString() !== "/Font") continue;
    if (!object.lookupMaybe(PDFName.of("BaseFont"), PDFName)?.asString().includes("NotoSans")) continue;
    const descendant = object.lookupMaybe(PDFName.of("DescendantFonts"), PDFArray)?.lookupMaybe(0, PDFDict);
    const descriptor = descendant?.lookupMaybe(PDFName.of("FontDescriptor"), PDFDict);
    descriptor?.delete(PDFName.of("FontFile2"));
  }
  const missingFontPreflight = await preflightFinalVoucherPrint(await missingFontPdf.save(), 1, {
    expectedVoucherCodes: [buildVoucherFixture().code], qrAreaMm: defaultVoucherTemplateLayout.qrArea,
  });
  assert.match(missingFontPreflight.errors.join(" "), /není vložený/);

  const missingMapPdf = await PDFDocument.load(print, { updateMetadata: false });
  for (const [, object] of missingMapPdf.context.enumerateIndirectObjects()) {
    if (object instanceof PDFDict && object.lookupMaybe(PDFName.of("Type"), PDFName)?.asString() === "/Font"
      && object.lookupMaybe(PDFName.of("BaseFont"), PDFName)?.asString().includes("NotoSans")) {
      object.delete(PDFName.of("ToUnicode"));
    }
  }
  const missingMapPreflight = await preflightFinalVoucherPrint(await missingMapPdf.save(), 1, {
    expectedVoucherCodes: [buildVoucherFixture().code], qrAreaMm: defaultVoucherTemplateLayout.qrArea,
  });
  assert.match(missingMapPreflight.errors.join(" "), /mapování znaků|mapování glyfů/);

  const stock = await generateResolvedVoucherBatchPrintPdf({
    batchNumber: "TEST-PREPRESS",
    items: [{ code: "PP-2026-PRE001" }, { code: "PP-2026-PRE002" }, { code: "PP-2026-PRE003" }],
  }, template);
  const stockPdf = await PDFDocument.load(stock, { updateMetadata: false });
  const stockPreflight = await preflightFinalVoucherPrint(stock, 3);
  assert.deepEqual(stockPreflight.errors, []);
  assert.equal(stockPreflight.pdfVersion, "1.7");
  assert.equal(stockPreflight.pdfXVerification, "STRUCTURALLY_VALIDATED");
  assert.equal(stockPreflight.pageCount, 3);
  for (const page of stockPdf.getPages()) {
    assert.deepEqual(roundBox(page.getMediaBox()), roundBox({ x: 0, y: 0, width: mm(216), height: mm(105) }));
    assert.deepEqual(roundBox(page.getCropBox()), roundBox({ x: 0, y: 0, width: mm(216), height: mm(105) }));
    assert.deepEqual(roundBox(page.getBleedBox()), roundBox({ x: 0, y: 0, width: mm(216), height: mm(105) }));
    assert.deepEqual(roundBox(page.getTrimBox()), roundBox({ x: mm(3), y: mm(3), width: mm(210), height: mm(99) }));
  }
  assert.notDeepEqual(getPageOverlayContent(stockPdf.getPage(0)), getPageOverlayContent(stockPdf.getPage(1)));
  const iccStreams = stockPdf.context.enumerateIndirectObjects().filter(([, object]) => object instanceof PDFStream && object.dict.get(PDFName.of("N")));
  assert.ok(iccStreams.length <= 2, `ICC streamů je ${iccStreams.length}, očekáváno nejvýše 2 sdílené profily.`);
});

test("classic-v2 ColorPoint master projde reálným PRINT/STOCK rendererem", async () => {
  const { generateResolvedVoucherBatchPrintPdf, generateResolvedVoucherPrintPdf } = await import("./voucher-pdf-core");
  const { preflightFinalVoucherPrint, preflightVoucherTemplateMaster } = await import("./voucher-template-preflight");
  const masterBytes = await readFile("src/features/vouchers/bootstrap-assets/classic-v2.pdf");
  const classic = requireVoucherTemplate("classic-v1");
  const template = {
    ...classic,
    allowedTypes: [...classic.allowedTypes],
    id: "classic-v2",
    key: "classic-v2",
    status: "PUBLISHED" as const,
    label: "Klasický v2 · ColorPoint uncoated",
    masterBytes,
    masterSha256: "a4d4e85b79f1c3ea062e4b568fac438a603b8c68e46d7813ead336e13c30cceb",
  } as unknown as Parameters<typeof generateResolvedVoucherPrintPdf>[1];
  const masterPreflight = await preflightVoucherTemplateMaster(masterBytes);
  assert.deepEqual(masterPreflight.errors, []);
  assert.equal(masterPreflight.pdfVersion, "1.7");
  assert.equal(masterPreflight.pdfXClaim, "PDF/X-4");
  assert.equal(masterPreflight.outputConditionIdentifier, "FujiFilm Revoria Uncoated (Fogra 52)");
  const masterPdf = await PDFDocument.load(masterBytes, { updateMetadata: false });
  const outputIntents = masterPdf.catalog.lookup(PDFName.of("OutputIntents"), PDFArray);
  const intentDictionary = masterPdf.context.lookup(outputIntents.get(0), PDFDict);
  assert.equal(intentDictionary.lookup(PDFName.of("Type"), PDFName).asString(), "/OutputIntent");
  const profileStream = masterPdf.context.lookup(intentDictionary.get(PDFName.of("DestOutputProfile")), PDFStream);
  assert.equal(createHash("sha256").update(decodePDFRawStream(profileStream as PDFRawStream).decode()).digest("hex"), "f05e0b3e453b5efb77714375df096abaa6d66e8cbcb96691bfa9260f930207ec");

  const trim = classic.layout.trim;
  const dynamicAreas = [classic.layout.valueArea, classic.layout.serviceArea, classic.layout.validityArea, classic.layout.codeArea, classic.layout.qrArea];
  for (const area of dynamicAreas) {
    const distances = [
      area.xMm - trim.xMm,
      area.yMm - trim.yMm,
      trim.xMm + trim.widthMm - (area.xMm + area.widthMm),
      trim.yMm + trim.heightMm - (area.yMm + area.heightMm),
    ];
    assert.ok(Math.min(...distances) >= 3, `Dynamická oblast není 3mm safe-area: ${JSON.stringify(area)}`);
  }

  const print = await generateResolvedVoucherPrintPdf(buildVoucherFixture({ templateKey: "classic-v2" }), template, { requirePrepress: true });
  const printPreflight = await preflightFinalVoucherPrint(print, 1);
  assert.deepEqual(printPreflight.errors, []);
  assert.equal(printPreflight.pdfVersion, "1.7");
  assert.equal(printPreflight.pdfXClaim, "PDF/X-4");
  assertVoucherFontSubsets(await PDFDocument.load(print));

  const items = Array.from({ length: 50 }, (_, index) => ({ code: `PP-2026-V2${String(index + 1).padStart(4, "0")}` }));
  const stock = await generateResolvedVoucherBatchPrintPdf({ batchNumber: "COLORPOINT-V2-50", items }, template, { requirePrepress: true });
  const stockPreflight = await preflightFinalVoucherPrint(stock, items.length);
  assert.deepEqual(stockPreflight.errors, []);
  assert.equal(stockPreflight.pageCount, 50);
  assert.equal(stockPreflight.pdfVersion, "1.7");
  assert.equal(stockPreflight.pdfXClaim, "PDF/X-4");
  const stockPdf = await PDFDocument.load(stock, { updateMetadata: false });
  assertVoucherFontSubsets(stockPdf);
  const pageOverlays = stockPdf.getPages().map((page) => getPageOverlayContent(page).toString("latin1"));
  assert.equal(new Set(pageOverlays).size, 50, "50 stránek musí mít unikátní dynamický overlay/QR.");
  assert.equal(stockPdf.context.enumerateIndirectObjects().filter(([, object]) => object instanceof PDFStream && object.dict.lookupMaybe(PDFName.of("Subtype"), PDFName)?.asString() === "/Image").length, 2, "QR musí zůstat vektorový a nesmí vytvořit raster image stream pro každou stránku.");
});

function assertVoucherFontSubsets(pdf: PDFDocument) {
  const subsetTags = new Set<string>();
  const fonts = pdf.context.enumerateIndirectObjects().flatMap(([, object]) => {
    if (!(object instanceof PDFDict) || object.get(PDFName.of("Subtype"))?.toString() !== "/Type0") return [];
    return [object];
  });
  let voucherFontCount = 0;
  for (const font of fonts) {
    const name = font.lookup(PDFName.of("BaseFont"), PDFName).asString();
    const tag = /^\/([A-Z]{6})\+/.exec(name)?.[1];
    if (tag) {
      assert.ok(!subsetTags.has(tag), `Opakovaný prefix podmnožiny ${tag}.`);
      subsetTags.add(tag);
    }
    if (!name.includes("NotoSans")) continue;
    voucherFontCount += 1;
    assert.match(name, /^\/[A-Z]{6}\+NotoSans-(Regular|Bold)$/);
    const descendant = font.lookup(PDFName.of("DescendantFonts"), PDFArray).lookup(0, PDFDict);
    const descriptor = descendant.lookup(PDFName.of("FontDescriptor"), PDFDict);
    assert.equal(descendant.get(PDFName.of("BaseFont"))?.toString(), name);
    assert.equal(descriptor.get(PDFName.of("FontName"))?.toString(), name);
    const stream = descriptor.lookup(PDFName.of("FontFile2"));
    assert.ok(stream instanceof PDFRawStream);
    const ttf = Buffer.from(decodePDFRawStream(stream).decode());
    assert.equal(stream.dict.lookup(PDFName.of("Length1"), PDFNumber).asNumber(), ttf.length);
    let sum = 0;
    for (let i = 0; i < ttf.length; i += 4) sum = (sum + ttf.readUInt32BE(i)) >>> 0;
    assert.equal(sum, 0xb1b0afba);
    const expectedPostscript = /NotoSans-Bold$/.test(name) ? "NotoSans-Bold" : "NotoSans-Regular";
    const extractedFont = fontkit.create(ttf);
    assert.equal(extractedFont.postscriptName, expectedPostscript);
    assert.equal(extractedFont.subfamilyName, expectedPostscript.endsWith("Bold") ? "Bold" : "Regular");
    assertFontNameMetadata(ttf, expectedPostscript.endsWith("Bold") ? "Bold" : "Regular");
    assert.equal(descriptor.get(PDFName.of("FontName"))?.toString(), name);
    const extractedWeight = expectedPostscript.endsWith("Bold") ? 700 : 400;
    const extractedOs2 = extractedFont["OS/2"] as typeof extractedFont["OS/2"] & { usWeightClass?: number; fsSelection?: { bold?: boolean; regular?: boolean } };
    assert.equal(extractedOs2.usWeightClass, extractedWeight);
    assert.equal(extractedOs2.fsSelection?.bold, extractedWeight === 700);
    assert.equal(extractedOs2.fsSelection?.regular, extractedWeight === 400);
    assert.deepEqual(Object.entries(extractedOs2.fsSelection ?? {}).filter(([, enabled]) => enabled).map(([flag]) => flag).sort(), [extractedWeight === 700 ? "bold" : "regular", "useTypoMetrics"]);
    assert.equal(ttf.readUInt16BE(readSfntTableOffset(ttf, "head") + 44), extractedWeight === 700 ? 1 : 0);
    for (let i = 0; i < ttf.readUInt16BE(4); i++) {
      assert.equal(ttf.readUInt32BE(12 + i * 16 + 8) % 4, 0);
    }
  }
  assert.ok(voucherFontCount > 0, "PDF musí obsahovat vložené podmnožiny Noto Sans.");
}

function readSfntTableOffset(bytes: Buffer, tableName: string) {
  const tableCount = bytes.readUInt16BE(4);
  for (let index = 0; index < tableCount; index += 1) {
    const record = 12 + index * 16;
    if (bytes.toString("ascii", record, record + 4) === tableName) return bytes.readUInt32BE(record + 8);
  }
  assert.fail(`Chybí tabulka ${tableName}.`);
}

function assertFontNameMetadata(bytes: Buffer, style: "Regular" | "Bold") {
  const nameOffset = readSfntTableOffset(bytes, "name");
  const count = bytes.readUInt16BE(nameOffset + 2);
  const stringsOffset = nameOffset + bytes.readUInt16BE(nameOffset + 4);
  const expected = new Map<number, string>([
    [1, "Noto Sans"], [2, style], [4, `Noto Sans ${style}`], [6, `NotoSans-${style}`], [16, "Noto Sans"], [17, style],
  ]);
  const found = new Map<number, string>();
  for (let index = 0; index < count; index += 1) {
    const record = nameOffset + 6 + index * 12;
    const platform = bytes.readUInt16BE(record);
    const language = bytes.readUInt16BE(record + 4);
    const nameId = bytes.readUInt16BE(record + 6);
    const length = bytes.readUInt16BE(record + 8);
    const offset = stringsOffset + bytes.readUInt16BE(record + 10);
    if (platform !== 3 || language !== 0x409 || !expected.has(nameId)) continue;
    const text = Array.from({ length: length / 2 }, (_, unit) => String.fromCharCode(bytes.readUInt16BE(offset + unit * 2))).join("");
    found.set(nameId, text);
  }
  for (const [nameId, value] of expected) assert.equal(found.get(nameId), value, `Name ID ${nameId}`);
}

function roundBox(box: { x?: number; y?: number; width: number; height: number }) {
  return {
    x: Math.round((box.x ?? 0) * 100) / 100,
    y: Math.round((box.y ?? 0) * 100) / 100,
    width: Math.round(box.width * 100) / 100,
    height: Math.round(box.height * 100) / 100,
  };
}

function getPageOverlayContent(page: ReturnType<PDFDocument["getPage"]>) {
  const contents = (page as unknown as {
    node: { Contents: () => { size: () => number; lookup: (index: number) => { getContents: () => Uint8Array } } };
  }).node.Contents();
  const streams = [] as Uint8Array[];

  for (let index = 0; index < contents.size(); index += 1) {
    const encoded = contents.lookup(index).getContents();

    try {
      streams.push(inflateSync(encoded));
    } catch {
      streams.push(encoded);
    }
  }

  return Buffer.concat(streams);
}

function pdfNumber(value: number) {
  return value.toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
}

type VoucherFixture = Omit<
  ReturnType<typeof buildBaseVoucherFixture>,
  "originalValueCzk" | "remainingValueCzk"
> & {
  originalValueCzk: number | null;
  remainingValueCzk: number | null;
};

function buildVoucherFixture(overrides: Partial<VoucherFixture> = {}): VoucherFixture {
  return {
    ...buildBaseVoucherFixture(),
    ...overrides,
  };
}

function buildBaseVoucherFixture() {
  return {
    id: "voucher-test",
    code: "PP-2026-A7K9X2",
    createRequestKey: null,
    createRequestFingerprint: null,
    type: VoucherType.VALUE as VoucherType,
    templateKey: "classic-v1",
    templateId: null as string | null,
    status: VoucherStatus.ACTIVE as VoucherStatus,
    effectiveStatus: VoucherStatus.ACTIVE as VoucherStatus,
    typeLabel: "Hodnotový poukaz",
    statusLabel: "Aktivní",
    valueLabel: "1 500 Kč",
    remainingLabel: "1 500 Kč",
    originalValueCzk: 1500,
    remainingValueCzk: 1500,
    serviceId: null,
    serviceNameSnapshot: null as string | null,
    servicePriceSnapshotCzk: null as number | null,
    serviceDurationSnapshot: null as number | null,
    validFrom: new Date("2026-01-01T00:00:00.000Z"),
    validUntil: new Date("2027-09-16T00:00:00.000Z"),
    issuedAt: new Date("2026-01-01T00:00:00.000Z"),
    renderPolicy: "STRICT_V1",
    cancelledAt: null,
    cancelledByUserId: null,
    cancelReason: null,
    updatedByUserId: null,
    purchaserName: "Marie Kupující",
    purchaserEmail: "marie@example.com",
    recipientName: "Obdarovaná",
    message: "Soukromé věnování",
    internalNote: "Neveřejná poznámka",
    createdByUserId: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    service: null,
    createdByUser: null,
    cancelledByUser: null,
    updatedByUser: null,
    redemptions: [],
    emailHistory: [],
  };
}
