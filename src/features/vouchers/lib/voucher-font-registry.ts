import path from "node:path";

export type VoucherFontFamily = {
  key: string;
  label: string;
  regularLatinPath: string;
  regularLatinExtPath: string;
  boldLatinPath: string;
  boldLatinExtPath: string;
};

const fontRoot = path.join(process.cwd(), "src", "features", "vouchers", "fonts");

/** Trusted server-side font catalogue. Fonts are deliberately not admin-uploadable. */
export const voucherFontRegistry: Readonly<Record<string, VoucherFontFamily>> = {
  "noto-sans": {
    key: "noto-sans",
    label: "Noto Sans",
    regularLatinPath: path.join(fontRoot, "noto-sans-latin-400-normal.ttf"),
    regularLatinExtPath: path.join(fontRoot, "noto-sans-latin-ext-400-normal.ttf"),
    boldLatinPath: path.join(fontRoot, "noto-sans-latin-700-normal.ttf"),
    boldLatinExtPath: path.join(fontRoot, "noto-sans-latin-ext-700-normal.ttf"),
  },
};

export function requireVoucherFontFamily(key: string) {
  const font = voucherFontRegistry[key];
  if (!font) throw new VoucherFontRegistryError();
  return font;
}

export class VoucherFontRegistryError extends Error {
  constructor() {
    super("Vybrané písmo voucheru není podporované.");
    this.name = "VoucherFontRegistryError";
  }
}
