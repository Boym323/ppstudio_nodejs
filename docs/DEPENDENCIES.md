# Dependencies

## CI-only report tools

`cloc`, `knip`, `jscpd`, `dependency-cruiser` a jeho dočasný TypeScript 6 parser se instalují v připnutých verzích pouze uvnitř report-only kroku GitHub Actions. Nejsou runtime ani projektovými npm závislostmi a nemění `package.json` ani lockfile. Podrobnosti o agregovaném reportu a veřejné dostupnosti GitHub artifactů jsou v [pravidlech CI](./DEVELOPMENT.md).

## Recovery a přístupy

- `react-rnd` (MIT, `10.5.3`) je použit pouze v OWNER Layout Toolu pro drag/resize zón voucheru; renderer zůstává serverový a PDF-native.
- Voucher Template Manager nepřidává storage SDK: používá existující lokální storage abstraction nad `MEDIA_STORAGE_ROOT`, `pdf-lib`, `@pdf-lib/fontkit`, `qrcode` a trusted registry písem.

- Mobilní ergonomie administrace nepřidává závislost; používá stávající React komponenty, Tailwind utility a CSS `env(safe-area-inset-bottom)`.

- Sjednocení veřejných media route nepřidává závislost; používá stávající Next.js Route Handler API, Prisma repository a lokální media storage adapter.

- Offline recovery OWNERa používá stávající runtime `tsx`, Prisma a Node `crypto`; nepřibyla žádná externí závislost. Neodstraňuj `tsx`, dokud zůstává script `admin:recover-owner` součástí provozního postupu.

Seznam důležitých knihoven a důvod jejich použití. Historické poznámky k jednotlivým etapám nejsou inventářem současného UI; autoritativní závislosti jsou v `package.json` a `package-lock.json`.

Atomický release mechanismus nepřidává žádnou npm závislost; používá existující Bash, systemd, `curl`, Node.js a Prisma CLI.

Constraint jednotkové kapacity slotu nepřidává žádnou závislost; používá existující PostgreSQL CHECK constraint a Prisma migrace.

Ochrana DB health alertu nepřidává žádnou závislost ani persistentní storage; používá lokální in-memory cooldown v Next.js route handleru.

Ošetření detailních DB dotazů health snapshotu nepřidává žádnou závislost; používá stávající `Response.json`, Prisma klient a serverový `console.error` pro neveřejnou diagnostiku a degradovaný health stav.

Explicitní `turbopack.root` nepřidává závislost; používá vestavěný Node.js modul `node:path`, který je součástí podporovaného Node 26 runtime.

Podrobnější release health diagnostika nepřidává závislost; používá stávající `curl`, Bash a dočasné soubory pro oddělené ověření health JSON a homepage.

Tichý startup readiness probe nepřidává závislost; používá stejný `curl` a Bash `sleep`, které release helper už vyžaduje.

## Aktuální verze stacku

Přímé verze hlavního stacku níže byly porovnány s `package.json` dne 29. 12. 2026 (příprava PP Studio `3.54.1`); pro přesné resolved verze platí `package-lock.json`. Po dalších aktualizacích ověř oba soubory.
- Zdroj pravdy je `package.json` v kořeni projektu.
- Jedinou podporovanou řadou je Node.js 26.x; konkrétní verzi autoritativně určuje [`.nvmrc`](../.nvmrc#L1), zatímco `package.json.engines` povoluje pouze `^26.0.0`. Konzistenci CI a deployment skriptu ověřuje `npm run runtime:check`.
- `next`: `16.5.3`
- `zod`: `^4.6.6` (lockfile: `4.6.7`, bezpečnostní oprava validace kolekcí).
- `nodemailer`: `^11.4.1` (lockfile: `11.4.1`; další upgrady ověř podle manifestu a lockfilu).
- Tranzitivní `fast-uri`: `3.1.9` (bezpečnostní opravy parsování URI; není přímá závislost v manifestu).
- `react`: `19.3.1`
- `react-dom`: `19.3.1`
- `tailwindcss`: `^4.3.5` (lockfile: `4.3.5`)
- `@tailwindcss/postcss`: `^4.3.5` (lockfile: `4.3.5`)
- `postcss`: není přímou závislostí; `package.json.overrides` vynucuje `8.5.23`, což potvrzuje lockfile.
- `prisma`: `7.10.1`
- `@prisma/client`: `7.10.1`
- `@prisma/adapter-pg`: `7.10.1`
- `@fullcalendar/react`: `^7.2.0` (lockfile: `7.2.0`) – jediný produkční planner dostupnosti s autosave.
- `react-email`: `6.11.23` a `@react-email/ui`: `6.11.23` – HTML e-maily a vývojové preview.
- `domutils`: `4.1.2` přes `htmlparser2` `12.0.0` v závislostním řetězci `@react-email/render` → `html-to-text`; úzký npm override aktualizuje parser pouze pro tuto větev. Node 26 podporuje její ESM parser při volání z CommonJS `html-to-text`.
- `glob`: npm override na `14.0.7` opravuje GHSA-3g3m-2fjr-6pw4 v tranzitivních závislostech `react-email` a `c8` → `test-exclude`; jejich dosavadní rozsahy `^13.0.6` zatím opravený major neumožňují. Používaná API (`glob`, `glob.sync`, `glob.glob`) zůstávají dostupná.
- `minimatch`: npm `overrides` na `11.0.10` jsou omezené na větve ESLint, TypeScript-ESLint a `test-exclude`. Tyto rodiče připínají starší major verze (`^3` nebo `^10`), přestože oprava GHSA-g3hv-75wg-m249 je dostupná od `11.0.1`; ověřené použití spoléhá jen na funkci `minimatch` a třídu `Minimatch`, které verze 11 zachovává.
- `@radix-ui/react-dialog`, `@radix-ui/react-alert-dialog`, `@radix-ui/react-dropdown-menu`, `@radix-ui/react-toast` – dialogy, drawery, menu a toast notifikace.
- `@tanstack/react-table`: `^9.3.8` – administrační tabulky.
- `recharts`: `^3.11.3` – grafy.
- `package.json.allowScripts` na npm 11 vědomě whitelisuje install hooky pro `prisma`, `@prisma/engines`, `sharp`, `esbuild` a `unrs-resolver`. Záznamy jsou připnuté na konkrétní verze, aby se při upgradu znovu explicitně zrevidovalo, které postinstall/preinstall skripty repo pouští.
- Historický lokální `npm audit` z 2. 7. 2026 hlásil `1 low` a `6 moderate` nálezů bez `high` / `critical`. **Jde o archivní výsledek**, nikoliv o aktuální bezpečnostní stav závislostí. Audit CI z 24. 10. 2026 na předchozím lockfilu odhalil `zod` (high), `nodemailer` (moderate) a `fast-uri` (moderate); opravy jsou zaznamenány výše. Aktuální nálezy ověř pomocí `npm audit --omit=dev --audit-level=high` v CI.
- `npm audit fix` nespouštěj bez kontroly navržených změn manifestu a lockfilu; starší audit vracel i nekompatibilní návrhy zásahu do `next` a `prisma`. Případné upgrady ověř samostatným dependency passem.
- `@playwright/test`: browser E2E test runner pro hlavní rezervační a admin flow; manifest drží `^1.66.1`, lockfile řeší `1.66.1`. Starší `1.59.1` dříve způsobovala problém při instalaci browseru v CI.
- `@axe-core/playwright`: automatizovaná axe kontrola přístupnosti v reprezentativních Playwright scénářích veřejného webu, rezervace a administrace.
- `c8`: V8 coverage reporter nad stávajícím `node --test` setupem; generuje HTML/LCOV/JSON reporty bez nutnosti přechodu na jiný test runner.
- `react` a `react-dom` drž vždy na přesně stejné patch verzi. U Next.js/React serverového renderu repo nesmí přijmout jednostranný bump jen `react`, protože CI pak spadne na runtime kontrolu `Incompatible React versions`.
- GitHub security automation teď stojí i na repo konfiguraci bez nových runtime závislostí:
  - `github/codeql-action`: statická bezpečnostní analýza JavaScript/TypeScript kódu
  - `actions/dependency-review-action`: PR diff kontrola rizikových dependency změn; aktuálně držíme major `v5`
  - `.github/dependabot.yml`: týdenní update PR pro `npm` a GitHub Actions
- Pro CI orchestrace v `.github/workflows/*.yml` je aktuální baseline `actions/checkout@v7`, `actions/setup-node@v7` a `actions/upload-artifact@v7`; tyto verze nejsou runtime závislost projektu, ale jsou součástí provozního dependency surface repozitáře a mají se udržovat spolu s touto dokumentací.
- Scheduled `npm audit --audit-level=high` je záměrně oddělený od ručních dependency passů: chceme failnout jen na `high`/`critical`, zatímco známé `low`/`moderate` větve dál sledujeme ručně v tomto dokumentu.
- `svix`: verifikace podpisu Resend webhooků (`svix-id`, `svix-timestamp`, `svix-signature`) nad raw request body.
- Matomo tracking nepřidává žádnou npm závislost; používá `next/script`, App Router navigation hooks a standardní `window._paq` frontu.
- Microsoft Clarity tracking také nepřidává žádnou npm závislost; používá `next/script` a veřejný Clarity tag přes inline init snippet.
- Meta Pixel tracking také nepřidává žádnou npm závislost; používá `next/script` a veřejný Meta `fbevents.js` tag přes inline init snippet.
- Booking/service Meta Pixel konverzní eventy také nepřidávají žádnou npm závislost; stojí na lokálním helperu nad `window.fbq` bez SDK balíku.
- Vyloučení přihlášeného admina z veřejného trackingu také nepřidává závislost; používá jen `next/headers` cookies check v `SiteShell` a existující session cookie jméno z auth helperu.
- Veřejné JSON-LD a Web Vitals reporting nepřidávají žádnou novou runtime závislost; JSON-LD používá vlastní serializer a Web Vitals používají `next/web-vitals` dodávané Next.js.
- Admin dashboard cockpit nepřidává žádnou npm závislost; jde o úpravu serverového read modelu, React/Tailwind prezentačních komponent.
- Pushover notifikace nepridavaji zadnou npm zavislost; serverova integrace pouziva vestaveny `fetch`, `URLSearchParams`, Prisma a existujici Next.js server action pattern.
- Voucher business vrstva nepřidává žádnou npm závislost; kódy generuje přes vestavěný Node.js `crypto`, DB logiku řeší Prisma a vstupy validuje existující `zod`.
- UX refaktor admin seznamu voucherů nepřidává žádnou npm závislost; jde jen o úpravu stávající serverové read vrstvy, Tailwind layoutu a badge stylů.
- Ruční odesílání voucheru e-mailem nepřidává žádnou npm závislost; používá stávající `EmailLog` outbox, existující worker, `nodemailer` provider a worker-safe PDF core `src/features/vouchers/lib/voucher-pdf-core.ts`.
- Dev generování e-mailových náhledů nepřidává žádnou npm závislost; `npm run email:previews` používá stávající `tsx`, Node `fs/promises` a existující renderer `renderEmailTemplate(...)`.
- UX refaktor admin detailu voucheru nepřidává žádnou npm závislost; jde jen o přeskupení existujících serverových read modelů, klientského e-mailového panelu a Tailwind layoutu.
- Aktuální FullCalendar planner `Volné termíny` nepřidává při úpravách hustoty UI novou npm závislost; používá stávající FullCalendar, React a Tailwind. Historický pravý inspektor byl odstraněn, proto není součástí současného editačního workflow.
- Oprava fragmentace chained booking slotů pro admin planner nepřidává žádnou npm závislost; používá stávající Prisma transakce a sdílenou coverage logiku.
- Repair helper `scripts/repair-legacy-chained-slots.mjs` nepřidává žádnou npm závislost; používá stávající `pg` driver a `DATABASE_URL`.
- Oprava planner read modelu pro `CANCELLED` bookingy nepřidává žádnou npm závislost; jde jen o úpravu stávající Prisma/Tailwind admin vrstvy.
- Oprava planneru pro historicky zrušené rezervace nepřidává žádnou npm závislost; jde o úpravu stávající Prisma doménové logiky archivace slotů a read/write modelu planneru nad existujícím Next.js/Prisma stackem.
- Admin vytvoření voucheru nepřidává žádnou novou knihovnu; používá existující Next.js server actions, React `useActionState` / lokální state pro živý náhled, Prisma a voucher Zod schéma.
- Admin uplatnění voucheru v detailu rezervace nepřidává žádnou novou knihovnu; formulář používá React `useActionState`, server action používá existující Zod/Prisma vrstvu a transakční voucher doménu.
- Evidence plateb a payment summary v admin detailu rezervace nepřidává žádnou novou knihovnu, payment SDK ani QR generátor; jde o TypeScript výpočet nad Prisma read modelem, existujícími `VoucherRedemption` daty a novým modelem `BookingPayment`.
- Individuální cena rezervace nepřidává žádnou novou knihovnu; používá existující Prisma migrace, Next.js server action, Zod validaci a sdílený payment summary helper.
- `CRM souhrn` v admin detailu klientky nepřidává žádnou novou knihovnu; používá existující Prisma read model, `Booking.finalPriceCzk`, `VoucherRedemption`, `BookingPayment` a sdílený TypeScript helper `getBookingPaymentSummary(...)`.
- Veřejné intended zadání voucheru v booking flow nepřidává žádnou novou knihovnu; používá existující React wizard, Next.js server action, Prisma a voucher validační helper.
- Veřejné ověření voucheru na `/vouchery/overeni` nepřidává žádnou novou knihovnu; používá existující Next.js server component route, Prisma, veřejný salon profil a serverový voucher validační helper.
- PDF generátor používá `pdf-lib`, `qrcode`, `@pdf-lib/fontkit` a `@fontsource/noto-sans` `6.0.1` plus dev typy `@types/qrcode`. Webové fonty jsou WOFF2 z Fontsource; PDF vkládá čtyři commitované TTF subsety (Latin a Latin Extended, Regular a Bold) v `src/features/vouchers/fonts/`. TTF vznikají reprodukovatelným offline převodem WOFF2 pomocí FontTools `4.61.1` a Brotli `1.2.0`; převod normalizuje chybná Regular metadata ve vstupech řezu 700 na Bold. OFL-1.1 v balíčku neuvádí Reserved Font Name; licence zůstává u assetů. Manifest eviduje vstupní a výstupní SHA-256 i metadata před/po převodu. Runtime ověřuje identifikaci řezu a nic nestahuje.
- Verzované master PDF vouchery, vektorový PRINT/DIGITAL export i registry šablon nepřidávají žádnou další závislost; používají existující PDF/QR/font stack. Master asset je verzovaný soubor v repozitáři, nikoli Media Manager upload.

## Core
- `next`: framework aplikace.
- `react`: UI knihovna.
- `react-dom`: renderování Reactu do DOM.

## Datová a aplikační vrstva
- `@prisma/client`: typovaný přístup k databázi nad booking doménou, adminem i provozními daty.
- `@prisma/adapter-pg`: oficiální PostgreSQL driver adapter pro Prisma 7 runtime.
- `pg`: PostgreSQL driver použitý pod Prisma adapterem.
- `prisma`: schema, migrace a generování klienta pro PostgreSQL.
- Hardening administrátorských pozvánek nepřidává závislost; používá stávající Prisma 7 transakce a PostgreSQL `FOR UPDATE` row locky pro atomické spotřebování tokenu a jeho revokaci při deaktivaci účtu.
- `zod`: validace env a serverových vstupů.
- `jose`: podpis a verifikace admin session.
- `nodemailer`: SMTP transport pro potvrzení rezervace a storno e-maily.
- Resend REST transport nepřidává SDK závislost; používá vestavěný `fetch`, stabilní HTTP `Idempotency-Key` z `EmailLog.id` a mapuje `providerMessageId` na Resend `email_id` pro webhook tracking.
- `image-size`: čtení rozměrů lokálně uložených obrázků pro metadata `MediaAsset`.
- `sharp`: lehká server-side image pipeline pro EXIF-normalized originál a varianty `optimized` + `thumbnail` při uploadu přes Media Library. Při upgrade na novější minor řadu nepoužívej v TypeScriptu namespace styl `sharp.Sharp`; aktuální kompatibilní pattern v repu je explicitní `import sharp, { type Sharp } from 'sharp'`.
- `server-only`: marker balík doporučený Next.js dokumentací pro server-only moduly; v tomhle projektu je instalovaný i kvůli běhu `node --test` mimo Next bundler, kde před testy registrujeme malý resolver hook a mapujeme `server-only` na prázdný stub jen v testovacím procesu.
- `dotenv`: načtení `.env` pro Prisma CLI konfiguraci.
- vestavěný Node.js `crypto`: generování a hashování action tokenů pro booking workflow bez další závislosti.
- vestavěný Node.js `crypto` také nově podepisuje odvozené tokeny pro chráněný owner ICS feed; nebyla přidána žádná externí iCalendar nebo calendar auth knihovna.
- Owner Pushover integrace byla pridana bez SDK baliku; POST na `https://api.pushover.net/1/messages.json` se sklada primo ve sdilene serverove implementaci `pushover-core` a Next.js `server-only` wrapper zustava oddeleny od standalone worker importu.
- Pro nové provozní approve/reject odkazy jsme nepřidávali žádnou další knihovnu; bezpečnost flow dál stojí na existujícím Node.js `crypto`, Prisma transakcích a Next.js App Router server actions.
- Ochrana proti `Failed to find Server Action` nepřidává novou knihovnu; používá vestavěné Next.js `deploymentId`, provozní env konfiguraci `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` a lokální observability helper v `instrumentation.ts` pro sanitizované shrnutí `next-action` headeru.
- Historický refaktor admin notifikací nepřidal knihovnu; aktuální HTML šablony však renderuje React Email v `src/lib/email/react-email/`.
- Ani zákaznická `.ics` příloha po potvrzení rezervace nepřidává novou knihovnu; používá lokální iCalendar utility a stávající SMTP vrstvu přes `nodemailer`.
- `booking-approved-v1` nyní používá React Email pro HTML, zatímco tvorba `.ics` přílohy zůstává v existující e-mailové orchestraci.
- Sdílené HTML bloky booking e-mailů jsou v `src/lib/email/react-email/_components/`; `src/lib/email/templates.ts` připravuje payloady, subject, plain text a přílohy. Viz `docs/REACT_EMAIL_MIGRATION.md`.
- Přepojení booking e-mailových kontaktů na `SiteSettings` nepřidává žádnou knihovnu; používá existující `getPublicSalonProfile()` / `getEmailBrandingSettings()` helpery a lokální HTML escapování.
- Nová owner notifikace `admin-booking-rescheduled-v1` při self-service přesunu rezervace nepřidává žádnou knihovnu; používá existující outbox `EmailLog`, renderer šablon a `SiteSettings.notificationAdminEmail`.
- Jediný 24h reminder rezervací také nepřidává novou knihovnu; scheduler, token workflow i outbox zápis používají stávající Next.js/Prisma/Node stack a existující `email:worker`.
- Admin přesun termínu také nepřidává novou knihovnu; drawer UI, auditní log i doménová validace běží čistě na stávajícím stacku Next.js, React, Prisma a Zod.
- Interní čas na úklid po službě nepřidává žádnou novou knihovnu; jde o rozšíření Prisma modelů `Service` a `Booking`, existující Zod validaci, stávající admin formulář/server actions a úpravy stávající booking/planner logiky.
- Refaktor detailu rezervace do decision panelu také nepřidává novou závislost; sticky header, action chooser, kompaktní summary card i zkrácená historie používají jen stávající Next.js App Router, React a Tailwind utility.
- Klientský self-service přesun termínu také nepřidává novou knihovnu; veřejná manage route, secure token flow a potvrzovací panel běží čistě na stávajícím stacku Next.js, React, Prisma a Zod.
- UX refaktor klientského self-service přesunu termínu také nepřidává novou knihovnu; hybridní seznam, kalendář, sticky mobilní souhrn, smooth scroll i Matomo eventy používají stávající React/Next primitives a lokální helpers.
- Přístupnost kontaktního kroku veřejného booking flow nepřidává žádnou knihovnu; používá nativní HTML vazby `label`/`aria-describedby`, React JSX a stávající Tailwind utility.
- Prefill klientky z admin detailu do ruční rezervace také nepřidává novou knihovnu; používá jen existující Next.js App Router search params, serverové read modely, React state a stávající booking drawer/action workflow.
- Ruční vytvoření rezervace v adminu také nepřidává novou knihovnu; drawer, deduplikace klientky i sdílené create jádro běží čistě na stávajícím stacku Next.js, React, Prisma a Zod.
- Normalizace a čitelné zobrazení telefonu klientky nepřidává žádnou novou knihovnu; pravidla jsou lokální TypeScript helper nad existující server-side validací.
- Uvolnění e-mailu u ruční rezervace také nepřidává novou knihovnu; změna stojí jen na Prisma migraci, Zod validaci a úpravě sdíleného booking engine.
- Booking submission audit využívá stejnou Prisma vrstvu a nezavádí další knihovnu pro rate limiting ani logování.
- Audit změn cen služeb také nepřidává novou závislost; používá stávající Prisma model, admin session mapování a server actions.
- UX refaktor pracovního přehledu `Rezervace` také nepřidává novou závislost; klikací statistiky, URL-driven filtr toolbar i seskupení seznamu používají jen stávající Next.js App Router, `next/form`, React a Prisma vrstvu.
- Admin login rate limit také nepřidává novou závislost; používá stávající Prisma model `BookingSubmissionLog` a vestavěný Node.js `crypto` pro hash fingerprintů.
- Stabilizační refaktor `booking-public`, `booking-flow` a `admin-slots` také nepřidává žádnou novou runtime ani dev dependency; jde čistě o přesun stávající logiky do menších interních modulů.
- Modul `Média` používá Next.js, React, Prisma, Zod, Node filesystem a `sharp` pro zpracování obrázků; `image-size` není deklarovanou přímou závislostí.
- UX refaktor `Média` také nepřidává žádnou novou závislost; dropzóna, tabs s počty, quick publish/unpublish i kompaktní edit dialog běží na stávajících React/Next primitives.
- Rozdělení portrétů na `PORTRAIT_HOME` a `PORTRAIT_ABOUT` také nepřidává žádnou novou závislost; používá stávající `MediaAsset` model, Prisma enum a public media helpery.
- Veřejná stránka `/studio` nepřidává žádnou novou závislost; galerii skládá z existující media vrstvy a `next/image`.
- Hardening `/studio` proti orphan media záznamům nepřidává žádnou novou závislost; používá stávající `localMediaStorage` a Node `fs` pro dev-only fallback `public/dev/studio/*`.
- Samostatný typ média pro `/kontakt` nepřidává žádnou novou závislost; jde pouze o rozšíření Prisma enumu `MediaType` a existující media vrstvy.
- Matomo integrace také nepřidává žádnou novou závislost; helper a CTA wrappers jsou lokální TypeScript/React moduly.
- Google Ads tag také nepřidává žádnou novou závislost; integrace používá pouze vestavěný `next/script` a lokální tracker helper.
- FAQPage JSON-LD a rozšířená FAQ stránka nepřidávají žádnou novou závislost; schema se generuje lokálním helperem a accordion zůstává na nativním HTML `details/summary`.
- Databázový základ voucherů nepřidává žádnou novou závislost; jde čistě o Prisma modely, enumy, migraci a budoucí doménovou vrstvu v `src/features/vouchers`.
- Provozní editace a ruční zrušení voucheru nepřidává žádnou novou knihovnu; server actions a formuláře používají stávající Next.js App Router, React `useActionState`, Prisma a Zod.

## Kvalita kódu
- `@typescript/native` `7.1.2` (`npm:typescript@7.1.2`): nativní CLI pro výchozí projektovou typovou kontrolu.
- `typescript` je alias `npm:@typescript/typescript6@6.0.2`; kompatibilitní balíček poskytuje `tsc6` a Compiler API, které lockfile připíná na TypeScript 6.0.3. TypeScript 6 má výchozí `types: []`, proto konfigurace explicitně načítá Node.js globální typy používané aplikací i nástroji.
- `eslint`: linting.
- `eslint-config-next`: pravidla lintu pro Next.js.
- `tsx`: lehký TypeScript runtime pro Node test runner a background worker skript.
- `@playwright/test`: end-to-end ověření v reálném browseru nad lokálním Next.js serverem; testy používají izolované Prisma fixture data a nejsou součástí běžného `npm test`.

`npm run typecheck` a `npm run typecheck:ts7` spouštějí TypeScript Native 7.1.2; `npm run typecheck:ts6` spouští TypeScript 6.0.3. CI oba kompilátory povinně ověřuje v samostatných souběžných jobech. TypeScript 6.0.3 je kompatibilní s Prisma 7.10.1 (peer dependency `typescript >=5.4.0`) a `typescript-eslint` 8.72.0 (rozsah `>=4.8.4 <6.1.0`); ESLint proto přes jméno balíčku `typescript` dál načítá jeho Compiler API.

Chování Next.js CLI popsané při ověření verze 16.4.3: výchozí typová kontrola přes projektové CLI při tehdejším aliasovém rozložení spouštěla `tsc6` (TypeScript 6.0.3); samostatný `typecheck` a CI job používaly TypeScript 7.0.2. Přímé použití TypeScriptu 7 v Next.js CLI tehdy prošlo v produkčním i E2E buildu. Po upgradu Next.js na 16.5.2 tyto podrobnosti znovu ověř před změnou konfigurace; `tsx` spouští TypeScript přes transpiler.

### Kompatibilita ESLint 10

K 2026-12-29 zůstává projekt na ESLint `9.39.5`; ESLint 9 je od 2026-08-06 EOL. Samostatná analýza DEP-02 na větvi `codex/dep-02-eslint-10` proti `origin/main` `e18815a696ce902c38a0382ec7ce3afd9e35a7a0` posoudila ESLint `10.17.0`. Výsledek je **NO-GO pro přímou migraci**: `eslint-config-next@16.5.3`, `typescript-eslint@8.79.0` a `eslint-plugin-react-hooks@7.1.1` ESLint 10 deklarují, ale `eslint-plugin-react@7.37.5`, `eslint-plugin-import@2.32.0` a `eslint-plugin-jsx-a11y@6.10.2` mají peer rozsahy končící u ESLint 9. Next konfigurace je už runtime adaptuje přes `@eslint/compat`, to však nemění jejich peer metadata. Izolované `npm ci` s ESLint 10 dokončilo instalaci s třemi `ERESOLVE overriding peer dependency` varováními; následné `npm ls eslint --all` skončilo `ELSPROBLEMS` a ukázalo všechny tři pluginy jako `invalid`. Takový strom nevyhovuje požadavku na validní peer dependencies.

Alternativy nebyly přijaty jako rovnocenná náhrada. `eslint-plugin-import-x` (4.20.5) deklaruje ESLint 10 a udržovaný TypeScript resolver 4.4.6 deklaruje ESLint bez omezení; šlo by tedy nahradit importní část, ale ne zbylé pluginy. `@eslint-react/eslint-plugin` (5.30.10) přijímá ESLint i TypeScript bez omezení, avšak nebyla doložena parita všech 22 aktivních pravidel `react/*` ani šesti aktivních pravidel `jsx-a11y/*`; jeho nasazení by navíc vyžadovalo odstranit `eslint-config-next` a sestavit vlastní Next konfiguraci. Samostatný `@next/eslint-plugin-next` by mohl zachovat 22 aktivních pravidel `@next/next/*`, ale neposkytne React, accessibility ani importní pravidla. Vlastní flat config proto dnes nemá doloženou úplnou paritu. `typescript-eslint@8.79.0` deklaruje TypeScript `>=4.8.4 <6.1.0`; projektový lint dál používá TS 6 alias, zatímco CI typechecky ověřují TypeScript 6 i 7 samostatně.

Referenční `--print-config` inventář zahrnuje TSX/TS soubory (114 aktivních pravidel: Next 22, React 22, Hooks 16, TypeScript 20, accessibility 6, import 1 a core/custom 27), JS/MJS (91 aktivních pravidel bez TS a části core pravidel) a výjimku bezpečnostního `no-restricted-syntax` pouze v `src/lib/http/trusted-client-ip.ts`. Aktivní importní kontrola je `import/no-anonymous-default-export`; resolver je v konfiguraci dodaný, ale samotný `--print-config` žádné `import/no-unresolved` pravidlo neukazuje. Při další analýze je nutné znovu vytvořit inventář a doložit stejnou sadu pravidel i lintovaných souborů. Proxy hlavičky `X-Forwarded-For` a `X-Real-IP` zůstávají chráněny konfigurací; tato analýza bezpečnostní pravidlo ani jeho výjimku neměnila.

`minimatch@11.0.10` overrides zůstávají zachované: v lockfile přepisují závislosti ESLint, TypeScript-ESLint a `test-exclude`, jejichž rodiče deklarují starší rozsahy, a zajišťují opravu GHSA-g3hv-75wg-m249. `npm audit` aktuálního stromu hlásil 0 nálezů. Neodstraňovat overrides bez nové kontroly konkrétního tranzitivního stromu. ESLint 10 znovu posoudit po deklarované peer podpoře React, import a JSX a11y pluginů, nebo předem doložit důvěryhodnou alternativu se zachováním všech aktivních pravidel. Při implementaci provést čisté `npm ci`, `npm ls`, úplný lint, oba typechecky, build, bezpečnostní regresní test proxy guardu, audit a srovnatelný benchmark. Peer konflikt neobcházet `overrides`, `--force` ani `--legacy-peer-deps`.

## Stylování
- `tailwindcss`: utility-first CSS framework.
- `@tailwindcss/postcss`: integrace Tailwindu do PostCSS.
- `clsx`: skládání className bez string chaosu.
- `tailwind-merge`: bezpečné slučování Tailwind tříd.

## Poznámky k veřejnému webu
- Nová veřejná část byla postavená bez dalších UI knihoven nebo animačních balíků.
- Cílem je nízká složitost, rychlý render a co nejmenší závislostní povrch pro marketingový web.
- Redesign stránky `/o-mne` také nepřidává žádnou novou závislost; hero, CTA, galerie certifikátů i placeholder stavy běží čistě na stávajícím stacku Next.js, React, Tailwind a lokálních SVG/CSS efektech.
- Refaktor stránky `/obchodni-podminky` také nepřidává žádnou novou závislost; finální právní copy, hero aside i obsahová navigace zůstávají na existujících public komponentách a Tailwind utilitách.

## Poznámky k datové vrstvě
- Prisma schema v1 používá enumy pro role, stavy slotů, stavy rezervací a e-mailové workflow.
- Zápis dostupnosti zůstává na Next.js + Prisma + Zod bez externího CMS nebo form builderu. Aktuální admin kalendář používá `@fullcalendar/react`.
- Historické UI slot formulářů a týdenního workspace bylo nahrazeno jediným FullCalendar plannerem; autosave a ochrana intervalů využívají vlastní React/Next/Prisma logiku.
- Produkční planner pro `OWNER` i `SALON` je FullCalendar s režimy prohlížení/přidání/odebrání a průběžným FIFO autosave. Draft-first koncept a hromadné publikování týdne byly odstraněny; viz `docs/ADR/0118-fullcalendar-planner-autosave-v1.md`.
- Kompaktní veřejný picker časů v `/rezervace` byl také upravený bez nové závislosti; grouping a disabled stavy běží čistě na stávajícím stacku React + TypeScript + Tailwind utilities.
- Pro bezpečné storno a přesun termínu není potřeba další knihovna; token workflow je navržený na úrovni DB přes hash + expiraci.
- E-mailové šablony i delivery vrstva zůstávají jednoduché a nepřidávají queue službu mimo PostgreSQL outbox.
- `Json` pole ve `Setting`, `BookingStatusHistory` a `EmailLog` ponechávají prostor pro evoluci bez destruktivních migrací.
- Audit ceníku je záměrně samostatný relační model `ServicePriceChangeLog`, ne další `Json` blob v `Service`, aby šlo změny filtrovat a řadit bez parsování payloadu.
- Ruční backfill strukturovaných textů služeb v DB nepřidává žádnou novou knihovnu; `scripts/backfill-service-copy.ts` používá existující `tsx`, `dotenv`, Prisma klienta a `@prisma/adapter-pg`.
- Admin sekce `Nastavení` a singleton `SiteSettings` byly doplněné bez nové knihovny; zůstáváme na stávajícím stacku Next.js, React, Prisma a Zod.
- Owner ICS feed pro Apple Kalendář byl přidaný bez nové závislosti; generování `.ics`, escapování i line folding běží v lokální utilitě nad standardním Node/TypeScript stackem.
- Klientská `.ics` příloha používá stejnou lokální iCalendar utilitu; nepřidávali jsme Google SDK, `.ics` generator balík ani novou mail knihovnu.
- Admin role-aware dashboardy používají jen existující Next.js, Prisma a React primitives; nepřidávali jsme další admin UI knihovnu ani CMS vrstvu.
- Nový operativní admin dashboard overview také běží bez nové ikonové nebo chart knihovny; používá Tailwind utility classes, lokální SVG ikony a serverový read model nad existující Prisma vrstvou.
- Konsolidace owner/salon admin route wrapperů do shared factory patternu proběhla bez přidání nové knihovny.
- Přestavba owner sekce `Přístupy` také zůstává bez nové UI nebo auth závislosti; používá jen stávající Next.js server actions, React klientské komponenty, Prisma a Zod.
- Invite aktivace a DB hesla pro admin přístupy byly přidané bez nové auth knihovny; tokeny i hash hesel běží na vestavěném Node.js `crypto` (`sha256`, `scrypt`).
- Admin workflow pro služby (seznam, filtry, editace a validační vrstva) bylo doplněné čistě nad existujícím stackem Next.js, React, Prisma a Zod.
- Rozšíření katalogu o public/pricing metadata zůstává čistě v současném stacku Prisma + Next.js server actions; nepřidává CMS, feature flag službu ani externí content backend.
- Ruční výběr doporučených služeb pro homepage zůstává v modelu `Service` a admin server actions; nepřidává CMS ani externí personalizační nebo analytickou službu.
- Přepracované workflow `Služby` a `Kategorie služeb` (create CTA, quick actions, reorder, warningy, mobilní list/detail flow) zůstává bez nové UI nebo drag-and-drop závislosti; běží čistě na stávajícím stacku Next.js, React, Prisma a Zod.
- Nový dark workspace `Kategorie služeb` používá jen React 19 primitives (`useActionState`, `useOptimistic`, `startTransition`) a nepřidává žádný drawer, icon ani form helper balík.
- Desktopové detaily `Služby` a `Kategorie služeb` nyní používají Radix Dialog/drawer primitives vedle lokálních React komponent a Tailwind stylů; viz `docs/RADIX_UI_MIGRATION.md`.
- Lokální media storage vrstva zůstává na stávajícím stacku Next.js, Prisma a Node filesystemu; `sharp` přidává jen lehkou upload-time normalizaci a varianty bez CDN a bez komplexního responsive image systému.

## DEP-04 – inventura, bezpečnost a optimalizace (2026-12-29)

Výchozí inventura DEP-04 byla provedena nad čistým `origin/main`/HEAD `58b70bcffebe30ad7055e5f98d67f77f3fb3dee3` na DEV hostu `zl-dev-web-ppstudio` (Node.js 26.15.1, npm 11.21.3). Následující tabulky zaznamenávají tehdejší důkazy; uzavírací práce proběhla 2026-12-29 na čistém `d2762f3d` v samostatné větvi `codex/dep-04-closeout`. DEV ani produkční databáze nebyly kontaktovány. DEP-01 implementace a ověření Noto Sans jsou dokončeny (samostatný PR #240 zůstává mimo tento maintenance PR); DEP-02 ESLint 10 se odkládá do dostupnosti kompatibilních pluginů. DEP-03 je analýza Prisma 7→8 v DokuWiki [[:ppstudio:prisma8-migrace|Prisma 8 migrace]]; Prisma 8 se vědomě odkládá, protože install/contract emit a DB testy nejsou ověřeny.

### Výchozí inventura a bezpečnost

| Metrika | Výsledek |
|---|---|
| Přímé balíčky | 31 produkčních a 19 vývojových záznamů v manifestu včetně typových balíčků |
| Lockfile | 885 instalovatelných záznamů, 805 jmen, 867 unikátních kombinací jméno/verze; 56 jmen má více verzí |
| Peer a integrita | `npm ls --all` bez problémů; 0 chybějících `integrity` u balíčků z registru; čisté `npm ci` uspělo |
| Registry a zdroje | Všech 885 záznamů používá `registry.npmjs.org`; žádné Git dependency ani vlastní registry |
| npm audit | Kompletní i `--omit=dev`: 0 zranitelností; čisté instalace rovněž 0 |
| Podpisy | `npm audit signatures`: `invalid: []`, `missing: []` |
| Licence | Lockfile uvádí licenci pro všech 885 záznamů. 10 variant `@img/sharp-libvips-*` (z toho osm pro Linux/glibc/musl) je `LGPL-3.0-or-later`; další platformní balíčky sharp obsahují LGPL ve složených licencích. Nejde o právní závěr; ověřit podmínky distribuce release archivu. |
| Install skripty | `npm install-scripts ls` v izolované instalaci nevrátil nezkontrolované přímé skripty; `npm ci` oběma režimy prošlo. Lockfile označuje hooky pro Prisma, esbuild, unrs-resolver a volitelné fsevents. fsevents není whitelisted, protože se na Linuxu neinstaluje; macOS scénář nebyl měřen. |
| Nativní soubory | V plné linuxové instalaci nalezeno 6 souborů `.node`; navíc jsou přítomné platformní SWC, Prisma a libvips binárky. |

`npm outdated` na přímých závislostech vrací pouze ESLint 9.39.5 a Prisma 7.10.1 jako zastaralé vůči aktuálním major verzím. Jde o výslovně odložené DEP-02/Prisma 8 oblasti, a proto zde nejsou znovu analyzovány. Ostatní přímé závislosti nemají novější verzi v rámci deklarovaného rozsahu.

Lockfile neobsahuje historii změn správců balíčků, takže z něj nelze spolehlivě vyhodnotit převody vlastnictví npm účtů. Tato změna správců nebyla auditována samostatným historickým registry reportem; ověřené registry podpisy potvrzují integritu publikovaných artefaktů, nikoli stabilitu vlastnictví.

### Overrides – účel, stav a rozhodnutí

| Override | Původní důvod a aktuální důkaz | Potřebnost / doporučení |
|---|---|---|
| `@prisma/config → effect@3.22.1` | Bezpečnostní oprava; Prisma config 7.10.1 deklaruje `effect@3.20.0`, lockfile vynucuje opravenou 3.22.1. Historie změny a changelog potvrzují bezpečnostní původ. | **Ponechat.** Odstranění bez ověření advisory by mohlo vrátit zranitelnou verzi. |
| `@eslint/config-array`, `@eslint/eslintrc`, `@typescript-eslint/typescript-estree`, `eslint`, `eslint-config-next → eslint-plugin-import`, `eslint-plugin-jsx-a11y`, `eslint-plugin-react` → `minimatch@11.0.10` | Bezpečnostní override GHSA-g3hv-75wg-m249; tyto větve dosud deklarují starší rozsahy. Lockfile potvrzuje 11.0.10; aktuální audit je čistý. | **Ponechat všechny uvedené větve.** Bezpečnou upstream náhradu rodičů nebylo doloženo. |
| `react-email → glob@14.0.7` | Původní bezpečnostní oprava pro starší React Email strom. `npm explain glob` ukazuje pouze `test-exclude@8.0.0`; `react-email@6.11.23` nemá větev glob. | **Odstraněn.** Aktualizovaný lockfile stále obsahuje aktivní `test-exclude → glob@14.0.7`; nevznikla nechráněná větev. |
| `test-exclude → glob@14.0.7` | Oprava GHSA-3g3m-2fjr-6pw4 v test/coverage řetězci; `npm explain glob` potvrzuje tuto aktivní větev. | **Ponechat.** API kompatibilita byla v DEP-02 ověřena, audit je čistý. |
| `test-exclude → minimatch@11.0.10` | Stejný bezpečnostní důvod jako výše; `test-exclude` má vlastní větev nezávislou na ESLint. | **Ponechat.** Nepokrývá ji override jiných rodičů. |
| `postcss@8.5.23` | Transitivní CSS toolchain; historie dokládá explicitní pin, ale původní commit nepřiřazuje konkrétní advisory. Lockfile řeší 8.5.23 a aktuální audit je čistý. | **Ponechat do ověření rodičovských rozsahů.** Není přímá závislost; důvod nepřepisovat jako doloženou security opravu. |
| `next@16.5.3` | Shoduje se s přesně připnutou přímou závislostí Next. | V aktuálním stromu neduplikuje balíček; **ponechat jako pojistku verze**. Odstranění nemá změřený přínos. |
| `find-my-way@9.7.0` | Historie dokládá změnu tranzitivní verze 9.6.0 → 9.7.0, nikoli konkrétní důvod/advisory. Aktuální strom i audit jsou čisté. | **Ponechat do ověření rodičovských rozsahů.** Bez dalšího důkazu neoznačovat za bezpečnostní opravu. |
| `sharp: "$sharp"` | Sjednocuje tranzitivní sharp na přímé `sharp@0.35.6`, aby se zabránilo rozdílným nativním binárkám. | **Ponechat.** Současný strom obsahuje jednu verzi. |
| `deepmerge-ts@8.0.1` | `@prisma/config@7.10.1` deklaruje `deepmerge-ts@8.0.2`; odstranění override v izolované větvi rozřešilo přesně 8.0.2. | **Odstraněn po ověření** čisté instalace, auditů, Prisma generate/validate a produkčního buildu; testy jsou uvedeny v uzavření DEP-04 níže. |
| `mysql2@3.26.0` | Historický changelog potvrzuje bezpečnostní opravu Prisma/CLI řetězce. | **Ponechat** bez nové kontroly upstream rodičů a advisories. |
| `js-yaml@4.3.2` | Historie potvrzuje bezpečnostní opravu ve vývojových e-mailových nástrojích. | **Ponechat**; jde o dev větev. |
| `@react-email/render → html-to-text → htmlparser2@^12.0.0` | Řeší React Email parserovou větev: opravený `domutils@4.1.2` nebyl dostupný v původním rozsahu. Lockfile potvrzuje htmlparser2 12.0.0 a kompatibilní domutils 4.1.2. | **Ponechat.** Neodstraňovat bezpečnostní řešení bez opraveného upstream rozsahu a čistého auditu. |

### Nálezy a plán

| ID | Nález, důkaz a soubory | Priorita | Doporučení / přínos | Riziko, regrese a odhad |
|---|---|---|---|---|
| DEP-04-01 | Produkční systemd worker spouští `npm run email:worker` přes `tsx`; worker i jeho import-check přímo používají `dotenv/config`. | P2 | **Dokončeno:** `tsx` i `dotenv` přesunuty do `dependencies` se zachováním verzí. Čistá produkční-only instalace načetla worker import graph přes `npm run email:worker:check-imports`; samotný worker nebyl připojen k databázi ani e-mailovému transportu. |
| DEP-04-02 | `allowScripts` měl zastaralý záznam `sharp@0.34.5`; manifest a lockfile používají `sharp@0.35.6`. | P3 | **Dokončeno:** záznam odstraněn. Čisté instalace prošly; sharp 0.35.6 bez instalačního hooku provedl syntetické PNG→WebP zpracování přes libvips 8.18.8. |
| DEP-04-03 | Override `deepmerge-ts@8.0.1` byl starší než deklarace upstream `@prisma/config@7.10.1` (`^8.0.1`, čisté rozřešení 8.0.2). | P3 | **Dokončeno:** override odstraněn po izolovaném ověření čistého auditu, `npm ls`, Prisma generate/validate, cílených testů a buildu. Žádné jiné override nebylo odstraněno. |
| DEP-04-04 | `sharp` instaluje platformní libvips sdílenou knihovnu, jejíž metadata zahrnují `LGPL-3.0-or-later`. | P2 | **Interní provoz doložen:** release skript vytvoří interní worktree na serveru a provede `npm ci`; `node_modules` se podle provozní dokumentace nedistribuuje. **Distribuce třetím stranám otevřená:** umístění a obsah případných archivů nebyly nezávisle ověřeny. Pokud by se distribuoval objektový kód obsahující libvips, před vydáním ověřit příslušné podmínky LGPL, zdrojový kód a možnost relinkování; toto není právní závěr. |
| DEP-04-05 | `overrides.react-email.glob` neměl odpovídající větev v lockfile; aktivní zůstává `test-exclude → glob@14.0.7`. | P3 | **Dokončeno:** odstraněna pouze větev React Email. Bezpečnostní override `test-exclude → glob@14.0.7` zůstal zachován a ověřen v lockfile i npm stromu. |

Nepoužitou přímou závislost se nepodařilo prokázat. `temporal-polyfill` se neimportuje přímo ze zdrojů PP Studio, ale je požadovaným peerem FullCalendar 7.2.0 a `@full-ui/headless-calendar` jej skutečně importuje; odstranit jej nelze. `@react-email/ui` dynamicky řeší CLI `react-email dev`; `esbuild` sdílí `tsx` a React Email CLI. Další velké runtime knihovny (`sharp`, `@napi-rs/canvas`, `pdfjs-dist`, `pdf-lib`, React Email, FullCalendar, tabulky, grafy, auth a validace) mají doloženou roli. Některé nástroje (typy, Playwright, axe, Prisma CLI) jsou používány kompilátorem, testy nebo release workflow; jejich odstranění z manifestu nemá doloženou úsporu.

### Měřený baseline

Všechny instalační/build metriky pochází z čistého `git archive` HEAD v `/tmp`, bez `.env` a bez přístupu k DEV/produkční DB. Full install použil `npm ci --include=dev`; prod install `npm ci --omit=dev`. Časy jsou jednorázová DEV host měření a závisejí na cache/IO.

| Metrika | Plný strom | `--omit=dev` |
|---|---:|---:|
| Instalace | 735 balíčků, 35 s | 405 balíčků, 28 s |
| `node_modules` (alokované místo) | 1,2 GB | 953 MB |
| `node_modules` (apparent bytes) | 1 048 139 772 B | 888 009 008 B |
| Max RSS npm ci | 1 445 436 kB | 1 258 432 kB |

Čistý `npm run build` s validními syntetickými env hodnotami a fiktivním `DATABASE_URL` na `127.0.0.1:1` skončil PASS za 142 s, max RSS 1 394 968 kB. Výstup `.next` 218 MB, `.next/server` 73 MB, `.next/static` 3,7 MB. 50 klientských JS souborů má 2 634 027 B (2,51 MiB) raw; gzip stream concatenovaných souborů měří 787 765 B, což je kompresní odhad, ne přesná velikost konkrétní HTTP navigace. Velikost `node_modules` se nesmí zaměnit se serverovým buildem ani staženým JS.

Max RSS z `npm ci` a buildu je vrchol procesu nástroje, nikoli dopad jednotlivé knihovny na běžící web. Per-package provozní paměť nebyla spolehlivě izolovatelná ani změřena; bez reprodukovatelného route workloadu by samostatné hodnoty byly zavádějící.

Největší fyzické adresáře plné instalace: `next` 213 MiB; `@prisma` 169 MiB; `@next` 108 MiB; `@typescript` 58 MiB; `@react-email` 50 MiB; `prisma` 40 MiB; `pdfjs-dist` 37 MiB; `@napi-rs` 34 MiB; `effect` 33 MiB; `@electric-sql` 25 MiB; `pdf-lib` 23 MiB; `@img` 19 MiB; `es-toolkit` 18 MiB; `playwright-core` 14 MiB; `prettier` 11 MiB; `@esbuild` 11 MiB; `recharts` 11 MiB; `es-abstract` 10 MiB; `@babel` 10 MiB; `@tailwindcss` 9 MiB. Jde o velikosti adresářů/branches, ne o velikosti jednotlivých npm tarballů. Z klientského JS je velká instalace hlavně serverová/vývojová; tyto počty nepředstavují payload jedné stránky.

### Závěr optimalizace

**Uzavření etap:** DEP-01 Noto Sans dokončeno a ověřeno; PR #240 je samostatný a není součástí tohoto dependency maintenance PR. DEP-02 ESLint 10 odloženo do dostupnosti bezpečné kompatibility pluginů. DEP-03 Prisma 8 vědomě odloženo, viz [[:ppstudio:prisma8-migrace|existující analýza migrace]]. DEP-04-01/02/03/05 dokončeny; DEP-04-04 potvrzuje současný interní model bez doložené distribuce binárního release artefaktu třetím stranám, ale skutečné umístění a obsah případných archivů zůstávají otevřené a jejich případná distribuce vyžaduje samostatnou licenční kontrolu. Zachovány všechny ostatní overrides včetně bezpečnostního `test-exclude → glob@14.0.7`.

Nebyla prokázána bezpečná změna, která by zmenšila klientský JS, produkční build nebo provozní paměť bez změny funkce. Potenciál úspory zůstává **0 B prokázaných**. Předchozí stav této historické auditní části je nahrazen výsledky DEP-04 uvedenými výše.

#### Uzavření DEP-04 – ověření na větvi `codex/dep-04-closeout`

| Kontrola | Výsledek |
|---|---|
| Čistá instalace | `npm ci --include=dev` PASS; `npm ci --omit=dev` PASS. Po přesunu `dotenv` do runtime závislostí prošla produkční-only kontrola `npm run email:worker:check-imports`. |
| Bezpečnost a strom | Úplný i produkční `npm audit`: 0 zranitelností; `npm audit signatures`: `invalid: []`, `missing: []`; `npm ls --all` bez `ELSPROBLEMS`. `npm install-scripts ls`: bez nezkontrolovaných install skriptů. |
| Prisma | `prisma generate` a `prisma validate` spuštěny s `DATABASE_URL` nasměrovanou na syntetický localhost port 1 a `DOTENV_CONFIG_PATH=/dev/null`; DB spojení nebylo provedeno. |
| Worker a média | Import workeru prošel v produkčním stromu. Cílené unit testy e-mailového workeru a media utility ověřily aplikační logiku; syntetický sharp smoke test vytvořil a načetl WebP 6×5. |
| Kvalita a build | Lint, TypeScript 6/7, produkční build, testy release skriptu, `changelog:check`, kontrola lockfile/overrides/allowScripts a `git diff --check` jsou součástí výsledků tohoto PR; kompletní CI se vyhodnotí až pro přesný PR commit. |
| Databáze / externí služby | Lokální Prisma příkazy a unit testy používaly syntetické hodnoty; DEV/produkční DB, reálné e-maily, storage a produkční služby nebyly kontaktovány. |

## Pravidla aktualizací
- Minimálně 1x měsíčně zkontrolovat bezpečnostní a major update.
- Před major updatem ověřit kompatibilitu a sepsat dopad.

## Provozní poznámka
- `node_modules` neni distributovany artefakt. Do repozitare ani prenosovych ZIP/TAR balicku nepatri.
- Reprodukovatelna instalace zavislosti na serveru je pouze `npm ci` z aktualniho `package-lock.json`.
- `npm run dev` a `npm run build` nyní automaticky spouštějí `prisma generate`, aby admin sekce nepoužívaly zastaralý Prisma klient po změnách schématu `EmailLog` a dalších modelů.
- Historické workflow týdenního planneru bylo nahrazeno FullCalendar; aktuální uložení změny jde přes `applyPlannerSelectionAction` a auditované Prisma transakce.
- Změny dostupnosti se ukládají jednotlivě přes klientskou FIFO frontu `PlannerLabSaveQueue` do PostgreSQL. Neexistuje serverový koncept týdne k hromadnému publikování ani samostatný websocket či externí queue systém.
- `dotenv` a `prisma/config` jsou potřeba i proto, že Prisma 7 CLI čte `DATABASE_URL` a `SHADOW_DATABASE_URL` mimo runtime validaci Next.js aplikace.
- Současný FullCalendar planner používá `@fullcalendar/react`, zatímco pravidla dostupnosti, booking ochrana a idempotence jsou v interní Next.js/Prisma vrstvě.
- DST hardening pro `Europe/Prague` nepřidává žádnou novou knihovnu; používá stávající `Intl.DateTimeFormat`, Prisma `DateTime` instants a lokální TypeScript helpery.
