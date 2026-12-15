import { randomInt } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { inflateSync } from "node:zlib";

import fontkit from "@pdf-lib/fontkit";
import { VoucherType } from "@/generated/prisma/browser";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFObjectCopier, PDFPage, PDFRawStream, cmyk, clip, decodePDFRawStream, endPath, popGraphicsState, pushGraphicsState, rectangle, type PDFFont } from "pdf-lib";
import QRCode from "qrcode";

import { formatVoucherValue } from "@/features/vouchers/lib/voucher-format";
import { type getVoucherDetail } from "@/features/vouchers/lib/voucher-read-models";
import { VoucherTemplateError } from "@/features/vouchers/lib/voucher-template-error";
import { siteConfig } from "@/config/site";
import { type ResolvedVoucherTemplate } from "@/features/vouchers/lib/voucher-template-repository";
import { requireVoucherTemplateById, resolveVoucherTemplate } from "@/features/vouchers/lib/voucher-template-repository";
import { getVoucherQrRenderGeometry, VOUCHER_PRINT_GEOMETRY, VOUCHER_QR_QUIET_ZONE_MODULES } from "@/features/vouchers/lib/voucher-template-layout";
import { fitVoucherTextToArea, VOUCHER_TEXT_HORIZONTAL_INSET_MM } from "@/features/vouchers/lib/voucher-text-fit";
import { getPersistedVoucherRenderMode } from "@/features/vouchers/lib/voucher-render-policy";
import { ensurePrintPdfMetadata } from "@/features/vouchers/lib/voucher-pdf-prepress";

type VoucherPdfData = NonNullable<Awaited<ReturnType<typeof getVoucherDetail>>>;
type VoucherStockBatchPdfItem = Pick<VoucherPdfData, "code">;
type VoucherTemplateRenderDefinition = Pick<ResolvedVoucherTemplate, "key" | "label" | "layout">;
type VoucherRenderOptions = { failOnTextOverflow?: boolean; renderMode?: "STRICT" | "HISTORICAL"; requirePrepress?: boolean };

export const MM_TO_PT = 72 / 25.4;
const MASTER_PAGE_SIZE_TOLERANCE_MM = 0.35;
export const VOUCHER_PRINT_WIDTH_MM = VOUCHER_PRINT_GEOMETRY.widthMm;
export const VOUCHER_PRINT_HEIGHT_MM = VOUCHER_PRINT_GEOMETRY.heightMm;
export const VOUCHER_TRIM_X_MM = VOUCHER_PRINT_GEOMETRY.trimXmm;
export const VOUCHER_TRIM_Y_MM = VOUCHER_PRINT_GEOMETRY.trimYmm;
export const VOUCHER_TRIM_WIDTH_MM = VOUCHER_PRINT_GEOMETRY.trimWidthMm;
export const VOUCHER_TRIM_HEIGHT_MM = VOUCHER_PRINT_GEOMETRY.trimHeightMm;

export const VOUCHER_PRINT_WIDTH_PT = mm(VOUCHER_PRINT_WIDTH_MM);
export const VOUCHER_PRINT_HEIGHT_PT = mm(VOUCHER_PRINT_HEIGHT_MM);
export const VOUCHER_TRIM_X_PT = mm(VOUCHER_TRIM_X_MM);
export const VOUCHER_TRIM_Y_PT = mm(VOUCHER_TRIM_Y_MM);
export const VOUCHER_TRIM_WIDTH_PT = mm(VOUCHER_TRIM_WIDTH_MM);
export const VOUCHER_TRIM_HEIGHT_PT = mm(VOUCHER_TRIM_HEIGHT_MM);

const FONT_ROOT = path.join(process.cwd(), "node_modules/@fontsource/noto-sans/files");
const fontRegularLatinPath = path.join(FONT_ROOT, "noto-sans-latin-400-normal.woff");
const fontRegularLatinExtPath = path.join(FONT_ROOT, "noto-sans-latin-ext-400-normal.woff");
const fontBoldLatinPath = path.join(FONT_ROOT, "noto-sans-latin-700-normal.woff");
const fontBoldLatinExtPath = path.join(FONT_ROOT, "noto-sans-latin-ext-700-normal.woff");

const dateFormatter = new Intl.DateTimeFormat("cs-CZ", {
  day: "numeric",
  month: "numeric",
  year: "numeric",
  timeZone: "Europe/Prague",
});

type FontPair = {
  primary: PDFFont;
  fallback: PDFFont;
  primaryCharacters: Set<number>;
  fallbackCharacters: Set<number>;
};

type DynamicTextOptions = {
  fontPair: FontPair;
  size: number;
  color: NonNullable<Parameters<PDFPage["drawText"]>[1]>["color"];
};

export function mm(value: number) {
  return value * MM_TO_PT;
}

export function buildVoucherPdfFilename(code: string) {
  const safeCode = code.replace(/[^A-Za-z0-9-]/g, "");

  return `voucher-${safeCode || "PP"}.pdf`;
}

export function buildVoucherPrintPdfFilename(code: string) {
  const safeCode = code.replace(/[^A-Za-z0-9-]/g, "");

  return `voucher-${safeCode || "PP"}-tiskove.pdf`;
}

export function buildVoucherVerificationUrl(code: string, baseUrl = siteConfig.canonicalUrl) {
  const url = new URL("/vouchery/overeni", baseUrl);
  url.searchParams.set("code", code);

  return url.toString();
}

export function buildVoucherPdfOverlayData(
  voucher: Pick<
    VoucherPdfData,
    "templateKey" | "type" | "originalValueCzk" | "remainingValueCzk" | "serviceNameSnapshot" | "servicePriceSnapshotCzk" | "validUntil" | "code"
  >,
) {
  return {
    templateKey: voucher.templateKey,
    value: voucher.type === VoucherType.VALUE ? formatVoucherValue(voucher) : voucher.serviceNameSnapshot?.trim() || "Služba",
    validUntil: voucher.validUntil ? dateFormatter.format(voucher.validUntil) : "Bez omezení",
    code: voucher.code,
    verificationUrl: buildVoucherVerificationUrl(voucher.code),
  };
}

export async function generatePersistedVoucherPrintPdf(voucher: VoucherPdfData) {
  if (!voucher.templateId) throw new VoucherTemplateError(voucher.templateKey, { message: "Voucher nemá přiřazenou šablonu." });
  const renderMode = getPersistedVoucherRenderMode(voucher);
  return generateResolvedVoucherPrintPdf(voucher, await resolveVoucherTemplate(await requireVoucherTemplateById(voucher.templateId)), { renderMode, requirePrepress: renderMode === "STRICT" });
}

export async function generatePersistedVoucherDigitalPdf(voucher: VoucherPdfData) {
  if (!voucher.templateId) throw new VoucherTemplateError(voucher.templateKey, { message: "Voucher nemá přiřazenou šablonu." });
  return generateResolvedVoucherDigitalPdf(voucher, await resolveVoucherTemplate(await requireVoucherTemplateById(voucher.templateId)), { renderMode: getPersistedVoucherRenderMode(voucher) });
}

/** Pure runtime renderer: receives an already resolved DB template, never Prisma or filesystem paths. */
export async function generateResolvedVoucherPrintPdf(voucher: VoucherPdfData, template: ResolvedVoucherTemplate, options: VoucherRenderOptions = {}) {
  const masterBytes = template.masterBytes;
  const pdf = await PDFDocument.load(masterBytes, { updateMetadata: false });
  validateMasterPageSize(pdf, template);
  const page = pdf.getPage(0);

  pdf.registerFontkit(fontkit);
  pdf.setTitle(`Dárkový poukaz ${voucher.code}`);
  pdf.setAuthor("PP Studio");
  pdf.setSubject(`Dárkový poukaz PP Studio · ${template.label}`);
  pdf.setCreator("PP Studio administrace");
  pdf.setProducer("PP Studio administrace");

  const { regularFont, boldFont } = await embedVoucherFonts(pdf);
  const qrCode = QRCode.create(buildVoucherVerificationUrl(voucher.code), { errorCorrectionLevel: "M" });

  drawVoucherOverlay(page, voucher, template, regularFont, boldFont, qrCode, options);
  setPrintPageBoxes(page, template);
  ensurePrintPdfMetadata(pdf);

  const bytes = await saveVoucherPrintPdf(pdf, regularFont, boldFont);
  if (options.requirePrepress) await assertFinalPrintPreflight(bytes, template, 1, [voucher.code]);
  return bytes;
}

export function buildVoucherStockPdfFilename(batchNumber: string) {
  const safeBatchNumber = batchNumber.replace(/[^A-Za-z0-9-]/g, "");

  return `voucher-stock-${safeBatchNumber || "serie"}.pdf`;
}

export async function generateResolvedVoucherBatchPrintPdf(
  batch: { batchNumber: string; items: readonly VoucherStockBatchPdfItem[] },
  template: ResolvedVoucherTemplate,
  options: VoucherRenderOptions = {},
) {
  const masterPdf = await PDFDocument.load(template.masterBytes, { updateMetadata: false });
  validateMasterPageSize(masterPdf, template);
  const pdf = await PDFDocument.create({ updateMetadata: false }); pdf.registerFontkit(fontkit);
  // One copier is deliberately reused for the whole batch. pdf-lib's public
  // copyPages() creates a fresh copier per call, which duplicates immutable
  // master images, fonts, and other resources for every stock page.
  const copier = PDFObjectCopier.for(masterPdf.context, pdf.context);
  const masterPage = masterPdf.getPage(0);
  const { regularFont, boldFont } = await embedVoucherFonts(pdf, masterPdf);
  for (const item of batch.items) {
    const copiedPageNode = copier.copy(masterPage.node);
    const copiedPage = PDFPage.of(copiedPageNode, pdf.context.register(copiedPageNode), pdf);
    pdf.addPage(copiedPage);
    const page = copiedPage;
    drawVoucherCodeAndQrOverlay(page, item.code, template, regularFont, boldFont, QRCode.create(buildVoucherVerificationUrl(item.code), { errorCorrectionLevel: "M" }), options);
    setPrintPageBoxes(page, template);
  }
  ensurePrintPdfMetadata(pdf, masterPdf, copier);
  pdf.setTitle(`Předtištěné vouchery ${batch.batchNumber}`); pdf.setAuthor("PP Studio"); pdf.setSubject(`Tisková série voucherů PP Studio · ${template.label}`); pdf.setCreator("PP Studio administrace"); pdf.setProducer("PP Studio administrace");
  const bytes = await saveVoucherPrintPdf(pdf, regularFont, boldFont);
  if (options.requirePrepress) await assertFinalPrintPreflight(bytes, template, batch.items.length, batch.items.map((item) => item.code));
  return bytes;
}

async function assertFinalPrintPreflight(bytes: Uint8Array, template: VoucherTemplateRenderDefinition, expectedPageCount: number, expectedVoucherCodes: readonly string[]) {
  const { preflightFinalVoucherPrint } = await import("./voucher-template-preflight");
  const result = await preflightFinalVoucherPrint(bytes, expectedPageCount, { expectedVoucherCodes, qrAreaMm: template.layout.qrArea });
  if (result.errors.length > 0) {
    throw new VoucherTemplateError(template.key, {
      code: "invalid_print_pdf",
      message: "Finální tiskové PDF neprošlo interním preflightem.",
    });
  }
}

function validateMasterPageSize(pdf: PDFDocument, template: VoucherTemplateRenderDefinition) {
  if (pdf.getPageCount() === 0) {
    throw new VoucherTemplateError(template.key, {
      code: "invalid_master_page_size",
      message: `Voucher template "${template.key}" has invalid page size. Expected ${formatPageSizeMm(template.layout.printPage.widthMm, template.layout.printPage.heightMm)}, got no pages.`,
    });
  }

  const actual = pdf.getPage(0).getSize();
  const expected = {
    width: mm(template.layout.printPage.widthMm),
    height: mm(template.layout.printPage.heightMm),
  };
  const tolerance = mm(MASTER_PAGE_SIZE_TOLERANCE_MM);

  if (Math.abs(actual.width - expected.width) > tolerance || Math.abs(actual.height - expected.height) > tolerance) {
    throw new VoucherTemplateError(template.key, {
      code: "invalid_master_page_size",
      message: `Voucher template "${template.key}" has invalid page size. Expected ${formatPageSizeMm(template.layout.printPage.widthMm, template.layout.printPage.heightMm)}, got ${formatPageSizeMm(actual.width / MM_TO_PT, actual.height / MM_TO_PT)}.`,
    });
  }
}

function formatPageSizeMm(widthMm: number, heightMm: number) {
  return `${formatMillimeters(widthMm)} × ${formatMillimeters(heightMm)} mm`;
}

function formatMillimeters(value: number) {
  return Number(value.toFixed(2)).toString();
}

export async function generateResolvedVoucherDigitalPdf(voucher: VoucherPdfData, template: ResolvedVoucherTemplate, options: VoucherRenderOptions = {}) {
  const trim = template.layout.trim;
  const printWidthPt = mm(template.layout.printPage.widthMm);
  const printHeightPt = mm(template.layout.printPage.heightMm);
  const trimXPt = mm(trim.xMm);
  const trimYPt = mm(trim.yMm);
  const trimWidthPt = mm(trim.widthMm);
  const trimHeightPt = mm(trim.heightMm);
  const printBytes = await generateResolvedVoucherPrintPdf(voucher, template, options);
  const pdf = await PDFDocument.create();
  const [printPage] = await pdf.embedPdf(printBytes, [0]);
  const page = pdf.addPage([trimWidthPt, trimHeightPt]);
  page.drawPage(printPage, { x: -trimXPt, y: -trimYPt, width: printWidthPt, height: printHeightPt });
  page.setTrimBox(0, 0, trimWidthPt, trimHeightPt);
  page.setCropBox(0, 0, trimWidthPt, trimHeightPt);
  pdf.setTitle(`Dárkový poukaz ${voucher.code}`);
  pdf.setAuthor("PP Studio");
  pdf.setSubject("Digitální dárkový poukaz PP Studio");
  pdf.setCreator("PP Studio administrace");
  pdf.setProducer("PP Studio administrace");
  return pdf.save();
}

function drawVoucherOverlay(
  page: PDFPage,
  voucher: VoucherPdfData,
  template: VoucherTemplateRenderDefinition,
  regularFont: FontPair,
  boldFont: FontPair,
  qrCode: ReturnType<typeof QRCode.create>,
  options: VoucherRenderOptions,
) {
  const layout = template.layout;
  const overlay = buildVoucherPdfOverlayData(voucher);
  const value = overlay.value;
  const valueAreaKey = voucher.type === VoucherType.VALUE ? "valueArea" : "serviceArea";
  const valueArea = layout[valueAreaKey];
  const valueTypography = valueArea.typography;
  const valueFont = valueTypography.fontWeight === "bold" ? boldFont : regularFont;
  const valueInsetMm = VOUCHER_TEXT_HORIZONTAL_INSET_MM[valueAreaKey];
  const valueFit = fitTextForArea(value, valueFont, valueArea, valueInsetMm, voucher.type === VoucherType.VALUE && options.renderMode === "HISTORICAL");
  if (valueFit.overflowed && voucher.type === VoucherType.VALUE && options.renderMode === "HISTORICAL") {
    throw new VoucherTemplateError(template.key, { code: "text_overflow", message: "Historickou částku se nepodařilo vykreslit bez zkrácení." });
  }
  assertTextFitsTemplate(valueFit, template, valueAreaKey, options);

  const valueLineHeight = mm(valueFit.lineHeightMm);
  const valueBottomY = mm(valueArea.baselineMm);
  const valueStartY = valueBottomY + (valueFit.lines.length - 1) * valueLineHeight;

  valueFit.lines.forEach((line, index) => {
    drawTextLine(page, line, getTextX(line, valueArea, valueFont, valueFit.fontSizePt, valueInsetMm), valueStartY - index * valueLineHeight, {
      fontPair: valueFont,
      size: valueFit.fontSizePt,
      color: voucherTextColor(valueTypography.color),
    });
  });

  const dateValue = overlay.validUntil;
  const validityArea = layout.validityArea;
  const validityFont = validityArea.typography.fontWeight === "bold" ? boldFont : regularFont;
  const validityInsetMm = VOUCHER_TEXT_HORIZONTAL_INSET_MM.validityArea;
  const validityFit = fitTextForArea(dateValue, validityFont, { ...validityArea, maxLines: 1 }, validityInsetMm);
  assertTextFitsTemplate(validityFit, template, "validityArea", options);
  drawFittedTextLines(page, validityFit, validityArea, validityFont, validityInsetMm);

  drawVoucherCodeAndQrOverlay(page, voucher.code, template, regularFont, boldFont, qrCode, options);
}

function drawVoucherCodeAndQrOverlay(
  page: PDFPage,
  code: string,
  template: VoucherTemplateRenderDefinition,
  regularFont: FontPair,
  boldFont: FontPair,
  qrCode: ReturnType<typeof QRCode.create>,
  options: VoucherRenderOptions,
) {
  const codeArea = template.layout.codeArea;
  const codeFont = codeArea.typography.fontWeight === "bold" ? boldFont : regularFont;
  const codeInsetMm = VOUCHER_TEXT_HORIZONTAL_INSET_MM.codeArea;
  const codeFit = fitTextForArea(code, codeFont, { ...codeArea, maxLines: 1 }, codeInsetMm);
  assertTextFitsTemplate(codeFit, template, "codeArea", options);
  drawFittedTextLines(page, codeFit, codeArea, codeFont, codeInsetMm);

  drawVoucherQr(page, qrCode, template);
}

function fitTextForArea(
  text: string,
  fontPair: FontPair,
  area: VoucherTemplateRenderDefinition["layout"]["valueArea"],
  horizontalInsetMm: number,
  historicalValueFallback = false,
) {
  return fitVoucherTextToArea(
    text,
    area,
    (value, size) => measureText(value, fontPair, size) / MM_TO_PT,
    horizontalInsetMm,
    historicalValueFallback ? { minimumFontSizePt: 0.1, ellipsisOnOverflow: false } : undefined,
  );
}

function drawFittedTextLines(
  page: PDFPage,
  fit: ReturnType<typeof fitTextForArea>,
  area: VoucherTemplateRenderDefinition["layout"]["valueArea"],
  fontPair: FontPair,
  horizontalInsetMm: number,
) {
  const lineHeight = mm(fit.lineHeightMm);
  const startY = mm(area.baselineMm) + (fit.lines.length - 1) * lineHeight;

  fit.lines.forEach((line, index) => {
    drawTextLine(
      page,
      line,
      getTextX(line, area, fontPair, fit.fontSizePt, horizontalInsetMm),
      startY - index * lineHeight,
      {
        fontPair,
        size: fit.fontSizePt,
        color: voucherTextColor(area.typography.color),
      },
    );
  });
}

function assertTextFitsTemplate(
  fit: ReturnType<typeof fitTextForArea>,
  template: VoucherTemplateRenderDefinition,
  areaKey: "valueArea" | "serviceArea" | "validityArea" | "codeArea",
  options: VoucherRenderOptions,
) {
  // Peněžní hodnota nesmí být na vydaném voucheru nikdy zkrácená. Ostatní
  // historické textové oblasti dál respektují dosavadní fitting mimo preflight.
  if ((!options.failOnTextOverflow && areaKey !== "valueArea") || !fit.overflowed) return;

  const labels = { valueArea: "Hodnota", serviceArea: "Služba", validityArea: "Platnost", codeArea: "Kód" } as const;
  throw new VoucherTemplateError(template.key, {
    code: "text_overflow",
    message: `Dynamický text se nevejde do oblasti „${labels[areaKey]}“ ani při minimální velikosti písma.`,
  });
}

function voucherTextColor(color: { c: number; m: number; y: number; k: number }) {
  return cmyk(color.c, color.m, color.y, color.k);
}

function drawVoucherQr(page: PDFPage, qrCode: ReturnType<typeof QRCode.create>, template: VoucherTemplateRenderDefinition) {
  const area = template.layout.qrArea;
  const geometry = getVoucherQrRenderGeometry(area, qrCode.modules.size);
  const moduleSize = mm(geometry.moduleSizeMm);
  const qrX = mm(geometry.xMm);
  const qrY = mm(geometry.yMm);
  const qrSize = moduleSize * geometry.totalModules;

  // Inset both the background and modules, keeping the full quiet zone
  // while preserving the master's placement frame along the area's edge.
  page.pushOperators(pushGraphicsState(), rectangle(qrX, qrY, qrSize, qrSize), clip(), endPath());
  page.drawRectangle({ x: qrX, y: qrY, width: qrSize, height: qrSize, color: cmyk(0, 0, 0, 0) });

  for (let row = 0; row < qrCode.modules.size; row += 1) {
    for (let column = 0; column < qrCode.modules.size; column += 1) {
      if (!qrCode.modules.get(row, column)) {
        continue;
      }

      page.drawRectangle({
        x: qrX + (column + VOUCHER_QR_QUIET_ZONE_MODULES) * moduleSize,
        y: qrY + (qrCode.modules.size - row - 1 + VOUCHER_QR_QUIET_ZONE_MODULES) * moduleSize,
        width: moduleSize,
        height: moduleSize,
        color: cmyk(0, 0, 0, 1),
      });
    }
  }

  page.pushOperators(popGraphicsState());
}

function getTextX(
  text: string,
  area: { xMm: number; widthMm: number; typography: { alignment: "left" | "center" } },
  fontPair: FontPair,
  size: number,
  widthInsetMm = 0,
) {
  const x = mm(area.xMm + widthInsetMm);
  const width = mm(area.widthMm - widthInsetMm * 2);

  return area.typography.alignment === "left"
    ? x
    : x + (width - measureText(text, fontPair, size)) / 2;
}

function setPrintPageBoxes(page: PDFPage, template: VoucherTemplateRenderDefinition) {
  const layout = template.layout;

  page.setMediaBox(0, 0, mm(layout.printPage.widthMm), mm(layout.printPage.heightMm));
  page.setCropBox(0, 0, mm(layout.printPage.widthMm), mm(layout.printPage.heightMm));
  page.setBleedBox(0, 0, mm(layout.printPage.widthMm), mm(layout.printPage.heightMm));
  page.setTrimBox(mm(layout.trim.xMm), mm(layout.trim.yMm), mm(layout.trim.widthMm), mm(layout.trim.heightMm));
}

// The shipped WOFF files already contain Latin and Latin Extended subsets.
// Restore their original TrueType tables instead of subsetting the glyphs again.
function unpackVoucherFont(woff: Buffer) {
  const count = woff.readUInt16BE(12);
  const ttf = Buffer.alloc(woff.readUInt32BE(16));
  const exponent = Math.floor(Math.log2(count));
  ttf.writeUInt32BE(woff.readUInt32BE(4), 0);
  ttf.writeUInt16BE(count, 4);
  ttf.writeUInt16BE(16 * 2 ** exponent, 6);
  ttf.writeUInt16BE(exponent, 8);
  ttf.writeUInt16BE(16 * count - 16 * 2 ** exponent, 10);

  let offset = 12 + count * 16;
  let adjustmentOffset = 0;
  for (let index = 0; index < count; index++) {
    const source = 44 + 20 * index;
    const target = 12 + 16 * index;
    const start = woff.readUInt32BE(source + 4);
    const compressed = woff.readUInt32BE(source + 8);
    const length = woff.readUInt32BE(source + 12);
    const bytes = woff.subarray(start, start + compressed);
    const table = compressed < length ? inflateSync(bytes) : bytes;
    table.copy(ttf, offset);
    woff.copy(ttf, target, source, source + 4);
    ttf.writeUInt32BE(woff.readUInt32BE(source + 16), target + 4);
    ttf.writeUInt32BE(offset, target + 8);
    ttf.writeUInt32BE(length, target + 12);
    if (woff.toString("ascii", source, source + 4) === "head") adjustmentOffset = offset + 8;
    offset += 4 * Math.ceil(length / 4);
  }
  if (!adjustmentOffset || offset !== ttf.length) throw new Error("Neplatná struktura fontu voucheru.");
  ttf.writeUInt32BE(0, adjustmentOffset);
  let checksum = 0;
  for (let index = 0; index < ttf.length; index += 4) checksum = (checksum + ttf.readUInt32BE(index)) >>> 0;
  ttf.writeUInt32BE((0xb1b0afba - checksum) >>> 0, adjustmentOffset);
  return ttf;
}

async function embedVoucherFonts(pdf: PDFDocument, master = pdf) {
  const [regularLatinBytes, regularLatinExtBytes, boldLatinBytes, boldLatinExtBytes] = await Promise.all([
    readFile(fontRegularLatinPath),
    readFile(fontRegularLatinExtPath),
    readFile(fontBoldLatinPath),
    readFile(fontBoldLatinExtPath),
  ]);
  const subsetTags = new Set<string>();
  const baseFont = PDFName.of("BaseFont");
  for (const [, object] of master.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFDict)) continue;
    const tag = /^\/([A-Z]{6})\+/.exec(object.get(baseFont)?.toString() ?? "")?.[1];
    if (tag) subsetTags.add(tag);
  }

  function embedSubset(bytes: Buffer, postScriptName: string) {
    let tag: string;
    do {
      tag = Array.from({ length: 6 }, () => String.fromCharCode(65 + randomInt(26))).join("");
    } while (subsetTags.has(tag));
    subsetTags.add(tag);
    return pdf.embedFont(unpackVoucherFont(bytes), { customName: `${tag}+${postScriptName}` });
  }

  const [regularLatin, regularLatinExt, boldLatin, boldLatinExt] = await Promise.all([
    embedSubset(regularLatinBytes, "NotoSans-Regular"),
    embedSubset(regularLatinExtBytes, "NotoSans-Regular"),
    embedSubset(boldLatinBytes, "NotoSans-Bold"),
    embedSubset(boldLatinExtBytes, "NotoSans-Bold"),
  ]);
  return {
    regularFont: createFontPair(regularLatin, regularLatinExt),
    boldFont: createFontPair(boldLatin, boldLatinExt),
  };
}

async function saveVoucherPrintPdf(pdf: PDFDocument, regular: FontPair, bold: FontPair) {
  await pdf.flush();
  for (const font of [regular.primary, regular.fallback, bold.primary, bold.fallback]) {
    const type0 = pdf.context.lookup(font.ref, PDFDict);
    const cidFont = type0.lookup(PDFName.of("DescendantFonts"), PDFArray).lookup(0, PDFDict);
    const descriptor = cidFont.lookup(PDFName.of("FontDescriptor"), PDFDict);
    const stream = descriptor.lookup(PDFName.of("FontFile2"));
    if (!(stream instanceof PDFRawStream)) throw new Error("Chybí vložený TrueType font voucheru.");
    // pdf-lib omits the required decoded length from embedded TrueType streams.
    stream.dict.set(PDFName.of("Length1"), PDFNumber.of(decodePDFRawStream(stream).decode().length));
  }
  return pdf.save();
}

function createFontPair(primary: PDFFont, fallback: PDFFont): FontPair {
  return {
    primary,
    fallback,
    primaryCharacters: new Set(primary.getCharacterSet()),
    fallbackCharacters: new Set(fallback.getCharacterSet()),
  };
}

function pickFont(character: string, fontPair: FontPair) {
  const codePoint = character.codePointAt(0) ?? 0;

  if (fontPair.primaryCharacters.has(codePoint) || !fontPair.fallbackCharacters.has(codePoint)) {
    return fontPair.primary;
  }

  return fontPair.fallback;
}

function measureText(text: string, fontPair: FontPair, size: number) {
  let width = 0;

  for (const character of text) {
    width += pickFont(character, fontPair).widthOfTextAtSize(character, size);
  }

  return width;
}

function drawTextLine(page: PDFPage, text: string, x: number, y: number, options: DynamicTextOptions) {
  let cursorX = x;
  let run = "";
  let runFont: PDFFont | null = null;

  for (const character of text) {
    const characterFont = pickFont(character, options.fontPair);

    if (runFont && characterFont !== runFont) {
      page.drawText(run, { font: runFont, x: cursorX, y, size: options.size, color: options.color });
      cursorX += runFont.widthOfTextAtSize(run, options.size);
      run = character;
    } else {
      run += character;
    }

    runFont = characterFont;
  }

  if (run && runFont) {
    page.drawText(run, { font: runFont, x: cursorX, y, size: options.size, color: options.color });
  }
}
