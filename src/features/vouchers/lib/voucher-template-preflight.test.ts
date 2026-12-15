import assert from "node:assert/strict";
import test from "node:test";

import { PDFDocument, PDFName, PDFString, StandardFonts, degrees } from "pdf-lib";
import QRCode from "qrcode";

import { VOUCHER_PRINT_GEOMETRY } from "./voucher-template-layout";
import { preflightFinalVoucherPrint, preflightVoucherTemplateMaster } from "./voucher-template-preflight";
import { ensurePrintPdfMetadata } from "./voucher-pdf-prepress";

const mm = (value: number) => value * 72 / 25.4;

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

async function makeMaster(rotation: number, withPrepress = true) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([mm(VOUCHER_PRINT_GEOMETRY.widthMm), mm(VOUCHER_PRINT_GEOMETRY.heightMm)]);
  page.setTrimBox(
    mm(VOUCHER_PRINT_GEOMETRY.trimXmm),
    mm(VOUCHER_PRINT_GEOMETRY.trimYmm),
    mm(VOUCHER_PRINT_GEOMETRY.trimWidthMm),
    mm(VOUCHER_PRINT_GEOMETRY.trimHeightMm),
  );
  page.setBleedBox(0, 0, mm(VOUCHER_PRINT_GEOMETRY.widthMm), mm(VOUCHER_PRINT_GEOMETRY.heightMm));
  page.setRotation(degrees(rotation));
  if (withPrepress) addTestOutputIntent(pdf);
  return Buffer.from(await pdf.save());
}

async function makeMasterWithoutExplicitBleedBox() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([mm(VOUCHER_PRINT_GEOMETRY.widthMm), mm(VOUCHER_PRINT_GEOMETRY.heightMm)]);
  page.setTrimBox(
    mm(VOUCHER_PRINT_GEOMETRY.trimXmm),
    mm(VOUCHER_PRINT_GEOMETRY.trimYmm),
    mm(VOUCHER_PRINT_GEOMETRY.trimWidthMm),
    mm(VOUCHER_PRINT_GEOMETRY.trimHeightMm),
  );
  addTestOutputIntent(pdf);
  return Buffer.from(await pdf.save());
}

function addTestOutputIntent(pdf: PDFDocument) {
  const profile = pdf.context.stream(makeTestCmykIccProfile(), { N: 4 });
  const profileRef = pdf.context.register(profile);
  const outputIntent = pdf.context.obj({
    Type: "OutputIntent",
    S: "GTS_PDFX",
    OutputConditionIdentifier: PDFString.of("Test CMYK"),
    DestOutputProfile: profileRef,
  });
  pdf.catalog.set(PDFName.of("OutputIntents"), pdf.context.obj([pdf.context.register(outputIntent)]));
  ensurePrintPdfMetadata(pdf);
}

async function makeFinalPrintQrPdf(qrCodes: Array<string | null>, baseUrl = "https://ppstudio.cz", printedCodes: string[] = qrCodes.map((code) => code ?? "PP-2026-ABCDEF")) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const size = mm(216);
  const height = mm(105);
  for (const [index, code] of qrCodes.entries()) {
    const page = pdf.addPage([size, height]);
    page.setCropBox(0, 0, size, height);
    page.setBleedBox(0, 0, size, height);
    page.setTrimBox(mm(3), mm(3), mm(210), mm(99));
    if (code) {
      const url = new URL("/vouchery/overeni", baseUrl);
      url.searchParams.set("code", code);
      const qr = QRCode.create(url.toString(), { errorCorrectionLevel: "M" });
      const moduleSize = mm(35) / (qr.modules.size + 8);
      const originX = mm(12);
      const originY = mm(12);
      for (let row = 0; row < qr.modules.size; row += 1) {
        for (let column = 0; column < qr.modules.size; column += 1) {
          if (!qr.modules.get(row, column)) continue;
          page.drawRectangle({
            x: originX + (column + 4) * moduleSize,
            y: originY + (qr.modules.size - row - 1 + 4) * moduleSize,
            width: moduleSize,
            height: moduleSize,
          });
        }
      }
    }
    page.drawText(printedCodes[index], { x: mm(60), y: mm(25), size: 12, font });
  }
  addTestOutputIntent(pdf);
  return Buffer.from(await pdf.save());
}

test("preflight masteru přijme efektivní Rotate 0", async () => {
  const result = await preflightVoucherTemplateMaster(await makeMaster(0));

  assert.equal(result.rotation, 0);
  assert.deepEqual(result.errors, []);
});

test("preflight masteru odmítne Rotate 180", async () => {
  const result = await preflightVoucherTemplateMaster(await makeMaster(180));

  assert.equal(result.rotation, 180);
  assert.match(result.errors.join(" "), /nepodporovanou rotaci 180/);
});

test("preflight masteru přijme BleedBox odvozený z MediaBoxu", async () => {
  const result = await preflightVoucherTemplateMaster(await makeMasterWithoutExplicitBleedBox());

  assert.equal(result.geometryValid, true);
  assert.deepEqual(result.errors, []);
});

test("preflight masteru odmítne chybějící OutputIntent", async () => {
  const result = await preflightVoucherTemplateMaster(await makeMaster(0, false));

  assert.equal(result.outputIntentPresent, false);
  assert.equal(result.pdfXVerification, "DECLARED");
  assert.match(result.errors.join(" "), /OutputIntent/);
  assert.match(result.errors.join(" "), /XMP/);
});

test("preflight kontroluje různé PDF formuláře se stejným lokálním názvem fontu", async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([mm(VOUCHER_PRINT_GEOMETRY.widthMm), mm(VOUCHER_PRINT_GEOMETRY.heightMm)]);
  page.setTrimBox(mm(3), mm(3), mm(210), mm(99));
  page.setBleedBox(0, 0, mm(216), mm(105));
  const glyph = pdf.context.register(pdf.context.stream(Buffer.from("0 0 m 1 1 l S")));
  const validFont = pdf.context.register(pdf.context.obj({
    Type: "Font", Subtype: "Type3", BaseFont: "ValidType3",
    CharProcs: { A: glyph }, Encoding: { Type: "Encoding", Differences: [0, "A"] },
  }));
  const invalidFont = pdf.context.register(pdf.context.obj({ Type: "Font", Subtype: "Type3", BaseFont: "InvalidType3" }));
  const form = (fontRef: typeof validFont) => pdf.context.register(pdf.context.stream(
    Buffer.from("BT /F1 12 Tf (X) Tj ET"),
    { Type: "XObject", Subtype: "Form", BBox: [0, 0, 20, 20], Resources: { Font: { F1: fontRef } } },
  ));
  const resources = pdf.context.register(pdf.context.obj({ XObject: { FormA: form(validFont), FormB: form(invalidFont) } }));
  page.node.set(PDFName.of("Resources"), resources);
  const pageContent = pdf.context.register(pdf.context.stream(Buffer.from("/FormA Do /FormB Do")));
  page.node.addContentStream(pageContent);

  const result = await preflightVoucherTemplateMaster(Buffer.from(await pdf.save()));
  assert.match(result.errors.join(" "), /Použitý Type3 font F1 nemá vložené glyph programy/);
});

test("preflight odmítne OutputIntent bez DestOutputProfile", async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([mm(VOUCHER_PRINT_GEOMETRY.widthMm), mm(VOUCHER_PRINT_GEOMETRY.heightMm)]);
  page.setTrimBox(mm(3), mm(3), mm(210), mm(99));
  page.setBleedBox(0, 0, mm(216), mm(105));
  const outputIntent = pdf.context.obj({ Type: "OutputIntent", S: "GTS_PDFX" });
  pdf.catalog.set(PDFName.of("OutputIntents"), pdf.context.obj([pdf.context.register(outputIntent)]));

  const result = await preflightVoucherTemplateMaster(Buffer.from(await pdf.save()));

  assert.equal(result.outputIntentPresent, true);
  assert.equal(result.outputIntentValid, false);
  assert.match(result.errors.join(" "), /DestOutputProfile/);
});

test("preflight finalu kontroluje všechny stránky a očekávaný počet", async () => {
  const pdf = await PDFDocument.create();
  for (let index = 0; index < 2; index += 1) {
    const page = pdf.addPage([mm(VOUCHER_PRINT_GEOMETRY.widthMm), mm(VOUCHER_PRINT_GEOMETRY.heightMm)]);
    page.setCropBox(0, 0, mm(216), mm(105));
    page.setBleedBox(0, 0, mm(216), mm(105));
    page.setTrimBox(mm(3), mm(3), mm(210), mm(99));
  }
  addTestOutputIntent(pdf);
  const { preflightFinalVoucherPrint } = await import("./voucher-template-preflight");
  const result = await preflightFinalVoucherPrint(await pdf.save(), 3);

  assert.equal(result.pageCount, 2);
  assert.equal(result.geometryValid, true);
  assert.match(result.errors.join(" "), /3 strán/);
  assert.equal(result.pdfXVerification, "DECLARED");
});

test("preflight odmítne PDF/X-4 PDF verzi nižší než 1.6", async () => {
  const bytes = await makeMaster(0);
  bytes.write("%PDF-1.5", 0, "ascii");
  const result = await preflightVoucherTemplateMaster(bytes);

  assert.equal(result.pdfVersion, "1.5");
  assert.match(result.errors.join(" "), /minimálně 1\.6/);
  assert.equal(result.pdfXVerification, "DECLARED");
});

test("preflight odmítne neplatné PDF", async () => {
  const result = await preflightVoucherTemplateMaster(Buffer.from("not a PDF"));

  assert.equal(result.geometryValid, false);
  assert.match(result.errors.join(" "), /nelze načíst/);
});

test("finální preflight dekóduje QR, ověří vytištěný kód, URL, duplicity i chybějící QR", async () => {
  const code = "PP-2026-ABCDEF";
  const valid = await preflightFinalVoucherPrint(await makeFinalPrintQrPdf([code]), 1, { expectedVoucherCodes: [code] });
  assert.equal(valid.qrValid, true);
  assert.deepEqual(valid.errors.filter((error) => /QR|voucheru|vytištěný kód/.test(error)), []);

  const mismatchedQr = await preflightFinalVoucherPrint(await makeFinalPrintQrPdf(["PP-2026-ZYXWVU"], "https://ppstudio.cz", [code]), 1, { expectedVoucherCodes: [code] });
  assert.match(mismatchedQr.errors.join(" "), /QR kód neodpovídá/);

  const wrongDomain = await preflightFinalVoucherPrint(await makeFinalPrintQrPdf([code], "https://example.invalid"), 1, { expectedVoucherCodes: [code] });
  assert.match(wrongDomain.errors.join(" "), /QR kód neodpovídá/);

  const duplicate = await preflightFinalVoucherPrint(await makeFinalPrintQrPdf([code, code]), 2, { expectedVoucherCodes: [code, code] });
  assert.match(duplicate.errors.join(" "), /duplicitní voucherové kódy/);

  const missing = await preflightFinalVoucherPrint(await makeFinalPrintQrPdf([null]), 1, { expectedVoucherCodes: [code] });
  assert.match(missing.errors.join(" "), /QR kód nelze dekódovat/);
});
