import { createCanvas } from "@napi-rs/canvas";
import fontkit from "@pdf-lib/fontkit";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFStream, decodePDFRawStream } from "pdf-lib";
import jsQR from "jsqr";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import path from "node:path";

import { inspectPdfPrepressMetadata } from "./voucher-pdf-prepress";
import { VOUCHER_PRINT_GEOMETRY } from "./voucher-template-layout";

const MM_TO_PT = 72 / 25.4;
const tolerancePt = MM_TO_PT * 0.35;
type PdfBox = { x: number; y: number; width: number; height: number };
type PdfPreflightMode = "MASTER" | "FINAL_PRINT";
type QrRenderArea = { xMm: number; yMm: number; widthMm: number; heightMm: number };

export type PdfXVerification = "DECLARED" | "STRUCTURALLY_VALIDATED" | "EXTERNALLY_VERIFIED";

export type VoucherTemplatePreflight = {
  pdfVersion: string | null;
  pageCount: number;
  mediaBox: PdfBox | null;
  cropBox: PdfBox | null;
  trimBox: PdfBox | null;
  bleedBox: PdfBox | null;
  rotation: number | null;
  encrypted: boolean;
  geometryValid: boolean;
  pageGeometryValid: boolean;
  outputIntentPresent: boolean;
  outputIntentValid: boolean;
  iccProfilePresent: boolean;
  iccProfileValid: boolean;
  outputConditionIdentifier: string | null;
  pdfXClaim: string | null;
  pdfXMetadataPresent: boolean;
  pdfXMetadataValid: boolean;
  pdfXVerification: PdfXVerification;
  usedFontCount: number;
  embeddedFontCount: number;
  qrPageCount: number;
  qrValid: boolean;
  warnings: string[];
  errors: string[];
};

function close(a: number, b: number) {
  return Math.abs(a - b) <= tolerancePt;
}

function isExpected(box: PdfBox, expected: PdfBox) {
  return close(box.x, expected.x) && close(box.y, expected.y) && close(box.width, expected.width) && close(box.height, expected.height);
}

function normalizeRotation(angle: number) {
  return ((angle % 360) + 360) % 360;
}

function emptyPreflight(overrides: Partial<VoucherTemplatePreflight> = {}): VoucherTemplatePreflight {
  return {
    pdfVersion: null,
    pageCount: 0,
    mediaBox: null,
    cropBox: null,
    trimBox: null,
    bleedBox: null,
    rotation: null,
    encrypted: false,
    geometryValid: false,
    pageGeometryValid: false,
    outputIntentPresent: false,
    outputIntentValid: false,
    iccProfilePresent: false,
    iccProfileValid: false,
    outputConditionIdentifier: null,
    pdfXClaim: null,
    pdfXMetadataPresent: false,
    pdfXMetadataValid: false,
    pdfXVerification: "DECLARED",
    usedFontCount: 0,
    embeddedFontCount: 0,
    qrPageCount: 0,
    qrValid: false,
    warnings: [],
    errors: [],
    ...overrides,
  };
}

function formatBox(name: string, box: PdfBox | null) {
  return box
    ? `${name} ${[box.x, box.y, box.width, box.height].map((value) => (value / MM_TO_PT).toFixed(2)).join(" × ")} mm`
    : `${name} chybí`;
}

function streamText(stream: PDFStream) {
  try {
    return Buffer.from(decodePDFRawStream(stream as never).decode()).toString("latin1");
  } catch {
    return "";
  }
}

function collectContentStreams(pdf: PDFDocument, content: PDFStream | PDFArray | undefined) {
  if (!content) return [];
  const values = content instanceof PDFArray
    ? Array.from({ length: content.size() }, (_, index) => pdf.context.lookupMaybe(content.get(index), PDFStream))
    : [content];
  return values.filter((value): value is PDFStream => value instanceof PDFStream);
}

function findShownFontNames(content: string) {
  const names: string[] = [];
  let activeFont: string | null = null;
  const textBlocks = content.matchAll(/\bBT\b([\s\S]*?)\bET\b/g);
  for (const block of textBlocks) {
    const body = block[1];
    const operations = body.matchAll(/\/([A-Za-z0-9_.+:-]+)\s+[-+\d.]+\s+Tf\b|(?:\((?:\\.|[^\\)])*\)|<[\da-fA-F\s]*>|\[[\s\S]*?\])\s*(?:Tj|TJ)|(?:\((?:\\.|[^\\)])*\)|<[\da-fA-F\s]*>)\s*['"]/g);
    for (const operation of operations) {
      if (operation[1]) activeFont = operation[1];
      else if (activeFont) names.push(activeFont);
    }
  }
  return names;
}

function checkUsedFonts(pdf: PDFDocument, pages: ReturnType<PDFDocument["getPages"]>) {
  const errors: string[] = [];
  const used = new Map<PDFDict | string, { font: PDFDict; name: string }>();
  const visitedForms = new Set<PDFStream | string>();

  const inspectResources = (resources: PDFDict | undefined, content: PDFStream | PDFArray | undefined, path: string) => {
    if (!resources || !content) return;
    const text = collectContentStreams(pdf, content).map(streamText).join("\n");
    const fontNames = findShownFontNames(text);
    const fontResources = resources.lookupMaybe(PDFName.of("Font"), PDFDict);
    for (const name of fontNames) {
      const font = fontResources?.lookupMaybe(PDFName.of(name), PDFDict);
      if (!font) {
        errors.push(`Použitý font ${name} v ${path} nemá odpovídající slovník prostředků.`);
        continue;
      }
      const identity = pdf.context.getObjectRef(font)?.toString() ?? font;
      if (!used.has(identity)) used.set(identity, { font, name });
    }

    const invokedXObjects = [...text.matchAll(/\/([A-Za-z0-9_.+:-]+)\s+Do\b/g)].map((match) => match[1]);
    const xObjects = resources.lookupMaybe(PDFName.of("XObject"), PDFDict);
    for (const name of invokedXObjects) {
      const xObject = xObjects?.lookupMaybe(PDFName.of(name), PDFStream);
      if (!xObject || xObject.dict.lookupMaybe(PDFName.of("Subtype"), PDFName)?.asString() !== "/Form") continue;
      const identity = pdf.context.getObjectRef(xObject)?.toString() ?? xObject;
      if (visitedForms.has(identity)) continue;
      visitedForms.add(identity);
      const childResources = xObject.dict.lookupMaybe(PDFName.of("Resources"), PDFDict) ?? resources;
      const objectId = typeof identity === "string" ? identity : `objekt-${visitedForms.size}`;
      inspectResources(childResources, xObject, `${path}/form ${objectId}`);
    }
  };

  pages.forEach((page, index) => inspectResources(page.node.Resources(), page.node.Contents(), `strana ${index + 1}`));

  let embeddedFontCount = 0;
  for (const { font, name } of used.values()) {
    const subtype = font.lookupMaybe(PDFName.of("Subtype"), PDFName)?.asString();
    const baseFont = font.lookupMaybe(PDFName.of("BaseFont"), PDFName)?.asString();
    const descendant = font.lookupMaybe(PDFName.of("DescendantFonts"), PDFArray)?.lookupMaybe(0, PDFDict);
    const descriptor = font.lookupMaybe(PDFName.of("FontDescriptor"), PDFDict)
      ?? descendant?.lookupMaybe(PDFName.of("FontDescriptor"), PDFDict);
    const descriptorName = descriptor?.lookupMaybe(PDFName.of("FontName"), PDFName)?.asString();
    const charProcs = font.lookupMaybe(PDFName.of("CharProcs"), PDFDict);
    if (subtype === "/Type3") {
      if (!charProcs || charProcs.entries().length === 0 || !font.get(PDFName.of("Encoding"))) {
        errors.push(`Použitý Type3 font ${name} nemá vložené glyph programy nebo mapování znaků.`);
      } else {
        embeddedFontCount += 1;
      }
      continue;
    }
    const stripSubset = (value: string | undefined) => value?.replace(/^\/[A-Z]{6}\+/, "/") ?? null;
    if (!descriptor || !baseFont || !descriptorName || stripSubset(baseFont) !== stripSubset(descriptorName)) {
      errors.push(`Použitý font ${name} (${subtype ?? "neznámý typ"}, ${baseFont ?? "bez jména"}) nemá konzistentní jméno a FontDescriptor.`);
      continue;
    }
    if (/\+/.test(baseFont) && !/^\/[A-Z]{6}\+/.test(baseFont)) {
      errors.push(`Použitý font ${name} má neplatný subset prefix.`);
    }
    const fontFileName = ["FontFile", "FontFile2", "FontFile3"].find((key) => descriptor.get(PDFName.of(key)) !== undefined);
    const fontFile = fontFileName ? pdf.context.lookupMaybe(descriptor.get(PDFName.of(fontFileName))!, PDFStream) : undefined;
    if (!fontFile) {
      errors.push(`Použitý font ${name} není vložený.`);
      continue;
    }
    let embeddedFont: ReturnType<typeof fontkit.create> | null = null;
    try {
      const bytes = decodePDFRawStream(fontFile as never).decode();
      embeddedFont = fontkit.create(bytes);
      if (!embeddedFont.characterSet?.length) throw new Error("empty glyph map");
      embeddedFontCount += 1;
    } catch {
      errors.push(`Vložený font ${name} nelze načíst nebo nemá použitelné mapování glyfů.`);
      continue;
    }
    const hasUnicodeMap = font.get(PDFName.of("ToUnicode")) !== undefined;
    const hasEncoding = font.get(PDFName.of("Encoding")) !== undefined;
    const cidMap = descendant?.get(PDFName.of("CIDToGIDMap"));
    if (baseFont.includes("NotoSans")) {
      if (fontFileName !== "FontFile2" || !hasUnicodeMap || !embeddedFont?.postscriptName?.includes("NotoSans") || !embeddedFont.familyName?.includes("Noto Sans")) {
        errors.push(`Použitý dynamický Noto Sans font ${name} nemá očekávaný TrueType subset, cmap a konzistentní name tabulku.`);
      }
    }
    if (subtype === "/Type0" ? (!hasUnicodeMap || (!cidMap && !hasEncoding)) : (!hasUnicodeMap && !hasEncoding)) {
      errors.push(`Použitý font ${name} nemá použitelné mapování znaků.`);
    }
  }

  return { errors, usedFontCount: used.size, embeddedFontCount };
}

async function checkRenderedQrCodes(
  bytes: Uint8Array,
  pageCount: number,
  options: { expectedBaseUrl?: string; expectedVoucherCodes?: readonly string[]; qrAreaMm?: QrRenderArea } = {},
) {
  const errors: string[] = [];
  const codes: string[] = [];
  const expectedBaseUrl = options.expectedBaseUrl ?? process.env.NEXT_PUBLIC_SITE_URL ?? process.env.NEXT_PUBLIC_APP_URL ?? "https://ppstudio.cz";
  const loadingTask = getDocument({
    data: new Uint8Array(bytes),
    useSystemFonts: false,
    disableFontFace: true,
    standardFontDataUrl: `${path.join(process.cwd(), "node_modules", "pdfjs-dist", "standard_fonts")}${path.sep}`,
  });
  const document = await loadingTask.promise;
  try {
    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const printedText = (await page.getTextContent()).items.map((item) => "str" in item ? item.str : "").join(" ");
      const printedCodes = [...printedText.matchAll(/PP-\d{4}-[A-Z0-9]{6}/g)].map((match) => match[0]);
      const expectedCode = options.expectedVoucherCodes?.[pageNumber - 1];
      if (printedCodes.length !== 1) {
        errors.push(`Strana ${pageNumber}: nelze jednoznačně zjistit vytištěný kód voucheru.`);
        continue;
      }
      if (expectedCode !== undefined && printedCodes[0] !== expectedCode) {
        errors.push(`Strana ${pageNumber}: vytištěný kód neodpovídá očekávanému voucheru.`);
        continue;
      }
      const pageCodes = expectedCode ? [expectedCode] : printedCodes;
      // 3× produces more than 3 px per minimum-size printed QR module while
      // keeping batch preflight bounded for series with hundreds of pages.
      const scale = 3;
      const viewport = page.getViewport({ scale });
      const cropLeft = options.qrAreaMm ? options.qrAreaMm.xMm * MM_TO_PT * scale : 0;
      const cropTop = options.qrAreaMm ? (VOUCHER_PRINT_GEOMETRY.heightMm - options.qrAreaMm.yMm - options.qrAreaMm.heightMm) * MM_TO_PT * scale : 0;
      const canvasWidth = options.qrAreaMm ? options.qrAreaMm.widthMm * MM_TO_PT * scale : viewport.width;
      const canvasHeight = options.qrAreaMm ? options.qrAreaMm.heightMm * MM_TO_PT * scale : viewport.height;
      const canvas = createCanvas(Math.ceil(canvasWidth), Math.ceil(canvasHeight));
      const context = canvas.getContext("2d");
      await page.render({
        canvasContext: context as never,
        viewport,
        canvas: canvas as never,
        ...(options.qrAreaMm ? { transform: [1, 0, 0, 1, -cropLeft, -cropTop] as [number, number, number, number, number, number] } : {}),
      }).promise;
      const image = context.getImageData(0, 0, canvas.width, canvas.height);
      const decoded = jsQR(image.data, image.width, image.height, { inversionAttempts: "attemptBoth" });
      canvas.width = 0;
      canvas.height = 0;
      if (!decoded) {
        errors.push(`Strana ${pageNumber}: QR kód nelze dekódovat.`);
        continue;
      }
      const printedCode = pageCodes[0];
      codes.push(printedCode);
      let actual: URL;
      try { actual = new URL(decoded.data); } catch {
        errors.push(`Strana ${pageNumber}: QR kód neobsahuje platnou ověřovací URL.`);
        continue;
      }
      const expected = new URL("/vouchery/overeni", expectedBaseUrl);
      expected.searchParams.set("code", printedCode);
      if (actual.href !== expected.href) errors.push(`Strana ${pageNumber}: QR kód neodpovídá vytištěnému voucheru nebo cílovému prostředí.`);
    }
  } finally {
    await loadingTask.destroy();
  }
  if (new Set(codes).size !== codes.length) errors.push("PDF obsahuje duplicitní voucherové kódy.");
  return { errors, qrPageCount: codes.length, qrValid: errors.length === 0 && codes.length === pageCount };
}

async function inspectVoucherPdf(
  bytes: Buffer,
  mode: PdfPreflightMode,
  expectedPageCount?: number,
  qrOptions?: { expectedBaseUrl?: string; expectedVoucherCodes?: readonly string[]; qrAreaMm?: QrRenderArea },
): Promise<VoucherTemplatePreflight> {
  const pdfVersion = /^%PDF-(\d+\.\d+)/.exec(Buffer.from(bytes.subarray(0, 16)).toString("latin1"))?.[1] ?? null;
  let pdf: PDFDocument;
  try {
    // ignoreEncryption lets us report encryption explicitly instead of
    // collapsing it into the generic invalid-PDF error.
    pdf = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  } catch {
    return emptyPreflight({ pdfVersion, errors: ["PDF nelze načíst nebo je neplatné."] });
  }

  if (pdf.isEncrypted) return emptyPreflight({ pdfVersion, encrypted: true, errors: ["PDF je zašifrované; tiskové PDF nesmí být šifrované."] });

  const pageCount = pdf.getPageCount();
  const errors: string[] = [];
  const warnings: string[] = [];
  const [pdfMajor, pdfMinor] = pdfVersion?.split(".").map(Number) ?? [];
  const pdfVersionValid = Number.isInteger(pdfMajor) && Number.isInteger(pdfMinor) && pdfMajor * 10 + pdfMinor >= 16;
  if (!pdfVersionValid) errors.push(`PDF verze ${pdfVersion ?? "neznámá"} je pro PDF/X-4 nedostatečná; vyžadována je minimálně 1.6.`);
  const expectedPageCountForMode = mode === "MASTER" ? 1 : expectedPageCount;
  if (expectedPageCountForMode !== undefined && pageCount !== expectedPageCountForMode) {
    errors.push(`${mode === "MASTER" ? "Master" : "Finální tiskové PDF"} má mít ${expectedPageCountForMode} ${expectedPageCountForMode === 1 ? "stránku" : "stránky"}, zjištěno ${pageCount}.`);
  }
  if (pageCount === 0) errors.push("PDF nemá žádnou stránku.");

  const expectedMedia = { x: 0, y: 0, width: VOUCHER_PRINT_GEOMETRY.widthMm * MM_TO_PT, height: VOUCHER_PRINT_GEOMETRY.heightMm * MM_TO_PT };
  const expectedTrim = { x: VOUCHER_PRINT_GEOMETRY.trimXmm * MM_TO_PT, y: VOUCHER_PRINT_GEOMETRY.trimYmm * MM_TO_PT, width: VOUCHER_PRINT_GEOMETRY.trimWidthMm * MM_TO_PT, height: VOUCHER_PRINT_GEOMETRY.trimHeightMm * MM_TO_PT };
  const pages = Array.from({ length: pageCount }, (_, index) => pdf.getPage(index));
  const firstPage = pages[0];
  const mediaBox = firstPage?.getMediaBox() ?? null;
  const cropBox = firstPage?.getCropBox() ?? null;
  const trimBox = firstPage?.getTrimBox() ?? null;
  const bleedBox = firstPage?.getBleedBox() ?? null;
  const rotation = firstPage ? normalizeRotation(firstPage.getRotation().angle) : null;
  const pageGeometryValid = pages.length > 0 && pages.every((page) => {
    const pageRotation = normalizeRotation(page.getRotation().angle);
    return pageRotation === 0
      && isExpected(page.getMediaBox(), expectedMedia)
      && isExpected(page.getCropBox(), expectedMedia)
      && isExpected(page.getBleedBox(), expectedMedia)
      && isExpected(page.getTrimBox(), expectedTrim);
  });
  const geometryValid = pageGeometryValid;

  if (pages.some((page) => normalizeRotation(page.getRotation().angle) !== 0)) {
    errors.push(`PDF má nepodporovanou rotaci ${rotation ?? "?"}°. Použijte rotaci 0°.`);
  }
  if (!geometryValid) {
    errors.push(`PDF nemá požadovanou geometrii (MediaBox/CropBox/BleedBox 216 × 105 mm, TrimBox 210 × 99 mm na offsetu 3 mm). Zjištěno: ${formatBox("MediaBox", mediaBox)}, ${formatBox("CropBox", cropBox)}, ${formatBox("TrimBox", trimBox)}, ${formatBox("BleedBox", bleedBox)}.`);
  }

  const metadata = inspectPdfPrepressMetadata(pdf);
  if (!metadata.outputIntent.present) errors.push("PDF nemá dokumentový OutputIntent.");
  else if (!metadata.outputIntent.valid) errors.push("PDF má neúplný OutputIntent; musí obsahovat /S /GTS_PDFX a DestOutputProfile s ICC streamem.");
  if (!metadata.outputIntent.profilePresent) errors.push("PDF nemá DestOutputProfile/ICC profil.");
  else if (!metadata.outputIntent.profileValid) errors.push("DestOutputProfile není platný ICC stream.");
  if (!metadata.xmp.present) errors.push("PDF nemá katalogová PDF/X XMP metadata.");
  else if (!metadata.xmp.valid) errors.push("PDF/X XMP metadata nedeklarují PDF/X-4.");
  if (metadata.pdfXConformanceInfoPresent) errors.push("PDF Info dictionary nesmí obsahovat GTS_PDFXConformance pro PDF/X-4.");

  if (metadata.xmp.claim && !metadata.xmp.valid) warnings.push(`PDF obsahuje deklaraci ${metadata.xmp.claim}, ale neprošla interní kontrolou.`);
  if (metadata.outputIntent.outputConditionIdentifier) warnings.push(`Output condition: ${metadata.outputIntent.outputConditionIdentifier}.`);

  const fontCheck = checkUsedFonts(pdf, pages);
  errors.push(...fontCheck.errors);
  let qrCheck = { errors: [] as string[], qrPageCount: 0, qrValid: false };
  if (mode === "FINAL_PRINT") {
    try {
      qrCheck = await checkRenderedQrCodes(bytes, pageCount, qrOptions);
      errors.push(...qrCheck.errors);
    } catch {
      qrCheck = { errors: ["QR kódy nelze bezpečně vykreslit a ověřit."], qrPageCount: 0, qrValid: false };
      errors.push(...qrCheck.errors);
    }
  }

  const structurallyValid = errors.length === 0;
  const pdfXVerification: PdfXVerification = structurallyValid ? "STRUCTURALLY_VALIDATED" : "DECLARED";

  return {
    pdfVersion,
    pageCount,
    mediaBox,
    cropBox,
    trimBox,
    bleedBox,
    rotation,
    encrypted: false,
    geometryValid,
    pageGeometryValid,
    outputIntentPresent: metadata.outputIntent.present,
    outputIntentValid: metadata.outputIntent.valid,
    iccProfilePresent: metadata.outputIntent.profilePresent,
    iccProfileValid: metadata.outputIntent.profileValid,
    outputConditionIdentifier: metadata.outputIntent.outputConditionIdentifier,
    pdfXClaim: metadata.xmp.claim,
    pdfXMetadataPresent: metadata.xmp.present,
    pdfXMetadataValid: metadata.xmp.valid,
    pdfXVerification,
    usedFontCount: fontCheck.usedFontCount,
    embeddedFontCount: fontCheck.embeddedFontCount,
    qrPageCount: qrCheck.qrPageCount,
    qrValid: mode === "MASTER" || qrCheck.qrValid,
    warnings,
    errors,
  };
}

export async function preflightVoucherTemplateMaster(bytes: Buffer): Promise<VoucherTemplatePreflight> {
  return inspectVoucherPdf(bytes, "MASTER");
}

export async function preflightFinalVoucherPrint(
  bytes: Uint8Array,
  expectedPageCount?: number,
  qrOptions?: { expectedBaseUrl?: string; expectedVoucherCodes?: readonly string[]; qrAreaMm?: QrRenderArea },
) {
  return inspectVoucherPdf(Buffer.from(bytes), "FINAL_PRINT", expectedPageCount, qrOptions);
}
