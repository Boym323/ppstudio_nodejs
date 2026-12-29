# ADR 0064: Voucher PDF generator v1

## Kontext
- Admin evidence voucherů už umí vytvoření, detail, uplatnění u rezervace a veřejný intended voucher flow.
- Obsluha potřebuje z detailu voucheru stáhnout tisknutelný dárkový poukaz bez ukládání PDF do databáze.
- PDF nesmí obsahovat interní poznámky, e-mail kupujícího, historii čerpání ani technická ID.

## Rozhodnutí
- PDF se generuje server-side přes `pdf-lib` v worker-safe `src/features/vouchers/lib/voucher-pdf-core.ts`; `src/features/vouchers/lib/voucher-pdf.ts` zůstává jako Next.js wrapper se `import "server-only"`.
- Routy jsou `/admin/vouchery/[voucherId]/pdf` a `/admin/provoz/vouchery/[voucherId]/pdf`.
- Sdílený route handler ověřuje session a roli `OWNER` nebo `SALON` na serveru, načte aktuální voucher read model a vrací `application/pdf` jako attachment.
- QR kód generuje `qrcode` a míří na veřejnou ověřovací URL `/vouchery/overeni?code=...` nad `siteConfig.url`.
- Veřejná ověřovací stránka používá bezpečný voucher read model a nezobrazuje kupujícího, interní poznámku, technická ID ani historii čerpání.
- Česká diakritika je řešená přes `@pdf-lib/fontkit` a Noto Sans z `@fontsource/noto-sans`.
- Grafický základ voucheru je verzovaný PDF master, který obsahuje logo a pevné kontaktní/grafické údaje. Voucher templates se nespravují přes Media Manager ani přes `SiteSettings.voucherPdfLogoMediaId`.
- Renderer po načtení masteru ověří rozměr jeho první stránky proti `template.layout.printPage` a poté do masteru doplní pouze dynamická voucherová data.

## Alternativy
- Puppeteer nebo jiné headless browser řešení: zamítnuto kvůli váze, deploy složitosti a zbytečně širokému runtime povrchu.
- Ukládat PDF do DB nebo souborového úložiště: zamítnuto pro první verzi, protože poukaz má vždy odrážet aktuální data voucheru.
- Použít jen standardní PDF fonty: zamítnuto, protože bezpečně nepokrývají českou diakritiku.
- Zavést samostatné upload/storage workflow pro voucher logo: zamítnuto, protože logo je součástí verzovaného PDF masteru.

## Důsledky
- PDF se generuje při každém stažení a není cacheované jako persistentní artefakt.
- Úpravy obsahu PDF se drží ve voucher doméně a musí dál respektovat bezpečný veřejný výstup.
- Neplatný rozměr masteru nesmí vést ke generování potenciálně vadného PDF; renderer vrací kontrolovanou `VoucherTemplateError` s template key a rozměry.
- QR URL musí zůstat funkční veřejná route, protože je vytištěná v už stažených PDF.
- Runtime má nové lehké PDF/QR/font závislosti, ale žádný headless browser.
- Standalone skripty a worker procesy musí používat `voucher-pdf-core.ts`; wrapper s `server-only` patří jen do Next.js runtime.

## Stav
- schváleno

## Dodatek: oddělení webových a PDF fontů (DEP-01, 2026-12-29)
- Web používá WOFF2 z přesně připnutého `@fontsource/noto-sans` `6.0.1`. PDF nepoužívá webové assety ani runtime převod: důvěryhodný katalog `voucher-font-registry.ts` odkazuje na čtyři commitované TTF subsety Latin/Latin Extended a Regular/Bold.
- TTF jsou reprodukovatelně převedeny z odpovídajících Fontsource WOFF2 pomocí FontTools `4.61.1` a Brotli `1.2.0`. Fontsource 6.0.1 dodává všechny soubory 700 s interní identifikací Regular; převodník proto normalizuje Name ID 1/2/4/6/16/17, `OS/2.usWeightClass`, `fsSelection` a `head.macStyle` podle skutečného řezu. `scripts/convert-voucher-fonts.py --check` porovnává výstup i manifest včetně vstupních/výstupních metadat a SHA-256.
- OFL-1.1 v balíčku neuvádí Reserved Font Name a povoluje modifikované kopie; licence je distribuována s assety. Core před vložením ověřuje TTF hlavičku, parsování, názvy, váhu i příznaky řezu; extrahované PDF fonty mají shodnou identifikaci s PDF BaseFont a FontDescriptor. Chybějící či nekonzistentní font vede ke kontrolované chybě. Zachované zůstávají unikátní šestiznakové prefixy, fallback, `FontFile2`, `Length1`, ToUnicode a preflight.
