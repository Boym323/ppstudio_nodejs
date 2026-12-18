# PP Studio – OPT-00 statická baseline

**Měření:** 18. 12. 2026 · **verze aplikace:** 3.48.2 · **větev při sběru:** `audit/opt-00-baseline`

Při původním sběru byl `HEAD` `b195d438e3ec8f6b25d857115b50aee74d909143`, ale pracovní strom nebyl čistý, protože auditní nástroje ještě nebyly commitnuté. Proto žádný report z tohoto běhu netvrdí `sourceCode.commitSha`; záznamy uvádějí referenční `headSha`, `measuredSha`, `workingTreeClean: false` a samostatná metadata `auditTools` včetně dostupných verzí. Čistý zdrojový commit pro tento běh nebyl doložen.

Po revizi PR #187 proběhl opakovaný měřicí běh v `2026-12-18T07-58-07Z/`. Jeho JSON reporty zachovávají tentýž výsledek pro aplikaci (625 produkčních TS souborů, 88 106 fyzických řádků, 78 665 řádků kódu; 107 klonů a 2,21 %; 4 450 funkcí a 0 parse chyb). Běh skončil s čistými lint/TS6/TS7 a cílenými auditními kontrolami; ESLint měl 3 warningy. Strom byl při sběru změněný auditní opravou a reporty, proto záznam uvádí `sourceCode.commitSha: null`, `auditTools.commitSha: null` a `workingTreeClean: false`, s referenčním `HEAD` i měřeným SHA zvlášť. První pokus `07-54-23Z` skončil na chybné aserci testu oddělení metadat; výstup zůstal zachován a úspěšný běh je v následujícím adresáři.

## Rozsah a prostředí

Aktuální `main` i `origin/main` ukazovaly na SHA auditu z 18. 12. 2026. Working tree byl před změnami čistý. Node.js `v24.24.0`, npm `11.21.3`, Next.js `16.5.2`; verze a závislosti ověřené v `package.json`/lockfile. `npm ci` nad hlavním projektem nebylo spuštěno, neproběhl npm audit ani čtení `.env`. Nástroje jsou přesně připnuté v `tools/audit/package.json` a odděleném lockfile; jejich instalace používala `npm ci --ignore-scripts --no-audit` z veřejného npm registru. Všechny výstupy nesou měřený SHA, datum a metodiku.

## Statická měření

### CLOC 2.12

| Oblast | Soubory | Fyzické řádky | Řádky kódu |
| --- | ---: | ---: | ---: |
| Produkční TypeScript/TSX `src` | 625 | 88 106 | 78 665 |
| Testy + 4 testovací podpůrné moduly v `src` | 282 | 51 904 | 46 924 |

Produkční čísla přesně odpovídají dřívějšímu auditu `b195d438`. Testový výběr má stejných 282 souborů jako historický report, ale o 17 fyzických i kódových řádků více. Čtyři testovací podpůrné soubory se kvůli porovnatelnosti počítají také do produkčního výběru. `cloc.json` ukládá souhrny, nikoli přesný seznam analyzovaných cest. Celková kategorizace tracked textových souborů, migrací, skriptů, konfigurace, dokumentace a modulů je ve stejném souboru. Generované cesty, externí `node_modules`, buildy a vlastní auditní skripty jsou vyloučené. Čerstvé výstupy opakovaného běhu jsou v [adresáři 2026-12-18T07-58-07Z](2026-12-18T07-58-07Z/).

Největší aplikační moduly podle kódových řádků: admin 38 345, booking 14 028, `src/lib` 7 141, vouchers 5 265, public 4 432, `src/app` 3 482 a komponenty 2 831.

### Knip 6.56.2

Základní režim se vstupy Next, package scripts, testů, Prisma konfigurace, e-mailového workeru a service workeru našel 6 souborových kandidátů, 200 exportů, 57 typů, 4 skupiny duplicitních exportů, závislosti `@fontsource/noto-sans`, `c8`, `tailwindcss` a chybějící přímou deklaraci `esbuild` v browser testu. Šest statických orphan kandidátů se shoduje s předchozím import grafem: `certificate-actions.ts`, `admin-service-categories-list.tsx`, `admin-service-category-form.tsx`, `admin-certificate-validation.ts`, `email-obfuscation.ts`, `media-image.ts`. Jsou potvrzené jako bez statického příchozího importu, ne jako bezpečné ke smazání; dynamické, frameworkové a externí reference je nutné ověřit v OPT-01.

Produkční-only režim při správně označených produkčních vzorech hlásí 20 souborů, 321 exportů, 73 typů a 3 závislosti (`@fontsource/noto-sans`, `@prisma/client`, `pg`). Je to kandidátní sada, ne potvrzené mazání; `security-headers.ts` je známý false positive kvůli odkazu z `next.config.ts`. `@fontsource/noto-sans` je používán přes CSS/PDF. `@prisma/client` a `pg` vyžadují kontrolu generovaného Prisma klienta a adapteru; žádná závislost nebyla odstraněna. Starší audit měl 17 produkčních souborových kandidátů, takže rozdíl 3 souborů je součástí srovnání konfigurací.

Závislosti `@fontsource/noto-sans` (CSS/PDF), `c8` (coverage shell) a `tailwindcss` (CSS) jsou známé false positives. `esbuild` je kandidát na chybějící přímou devDependency, bez opravy v OPT-00. Produkční-only běh se po explicitním označení produkčních vzorů zaznamenává v `knip-production.json`; nic se neopravovalo ani nemazalo.

### jscpd 5.4.4

| Oblast | Klony | Duplicitní řádky | Skenované řádky | Podíl |
| --- | ---: | ---: | ---: | ---: |
| Produkce | 107 | 1 936 | 87 529 | 2,21 % |
| Testy | 327 | 4 200 | 57 777 | 7,27 % |

Produkční výsledek odpovídá historické baseline. Testy jsou nyní měřené samostatně, proto číslo nelze přímo srovnávat se starším kombinovaným reportem `src + E2E` (437 klonů, 6 193 řádků, 4,26 %). `jscpd.json` obsahuje cesty a rozsahy, nikoli zdrojové fragmenty.

### dependency-cruiser 18.9.1

Plný graf zahrnuje `src`, provozní skripty, Prisma konfiguraci, instrumentation a service worker: 1 008 modulů a 3 759 hran, z toho 3 458 runtime a 301 type-only. TypeScript aliasy, package exports a `tsPreCompilationDeps` jsou zapnuté, `node_modules` se neprochází. Jsou oddělené 2 runtime cykly ve voucherovém SCC, 4 type-only cykly a 0 unresolved importů. Tato konfigurace rozlišuje type-only hrany přímo a zahrnuje více vstupních kořenů, takže počty modulů/hran nejsou jeden k jednomu s archivním grafem.

### TypeScript AST

TypeScript compiler API `6.0.3` zpracovalo 625 produkčních TS/TSX/MTS souborů bez parse chyb a našlo 4 450 funkcí/callbacků. Rozhodovací skóre podle zde popsané metodiky: 240 funkcí nad 10, 77 nad 20, 14 nad 50; 138 funkcí má přes 100 fyzických řádků. Největší komponenta `BookingFlow`: 1 441 řádků, skóre 53, 28 `useState`, 17 `useEffect`, 38 `useRef`, 14 `useMemo`, 2 `useCallback`, po jednom `useActionState` a `useLayoutEffect`. Ternární výraz `?:` se započítává jako rozhodnutí; `if`, smyčky, `catch`, netypové `case` a operátory `&&`, `||`, `??` také přidávají po bodu. `switch` sám bod nepřidává. Vnořené funkce se počítají samostatně, nikoli do rodičovské funkce. Metodika je také v `ast.json` a testována cíleným fixture.

### ESLint a TypeScript

`npm run lint`: PASS, 0 chyb, 3 warningy ve stejných souborech jako v archivním auditu. `npm run typecheck:ts6`: PASS. `npm run typecheck:ts7`: PASS. Lokální TS6 CLI/API je `6.0.3`, lockfile uvádí alias `6.0.2`; čistá reinstalace hlavního projektu by tuto odchylku ověřila, ale v OPT-00 se kvůli změně prostředí neprováděla.

## Srovnání s referencí `b195d438`

Produkční CLOC a jscpd hodnoty se shodují přesně. AST statistiky se také shodují s historickými počty po vyloučení `src/test`. Testový CLOC výběr má odchylku +17 řádků. Knip zachycuje shodných šest statických orphan souborů; počty exportů a typů se liší o −1. Jeho produkční-only výběr má 20 kandidátů proti archivním 17. dependency-cruiser nyní klasifikuje type-only hrany explicitně a má více vstupních kořenů, proto se počty modulu/hran nesrovnávají jako přímá regrese.

## CI a PR #186

CI run `50128637709` pro přesný baseline SHA: 12/12 jobů PASS; celkový wall čas 313 s. Krokové časy `npm ci`: 10–25 s; lint 21 s; TypeScript 6 15 s; TypeScript 7 4 s; build 29 s; E2E build 31 s; unit + DB integrační testy 174 s; jednotlivé Playwright joby 151–217 s. CodeQL `50128637314` a Security Audit `50128637310` také PASS. Jde o jeden běh, nikoli statistický CI průměr.

PR #186 byl při sběru otevřený, neměnil se: `feat/marketing-analytics-182-183` → `main`, head `38102a8f1ad853e97a0c96ab47b592a84919b17e`, mergeable, všechny hlášené kontroly úspěšné.

## Výkonnostní měření

Všechna tato měření jsou **NOT MEASURED**: veřejné route/Lighthouse, JS/CSS bundle, cold/warm cache, TTFB/LCP/CLS/TBT, BookingFlow React profiler, dostupnost/rezervace/API p50/p95/DB query count a Matomo upstream/dashboard/failover.

DokuWiki uvádí oddělené DEV a PROD databáze, ale poslední provozní záznam z 15. 12. říká, že PP Studio DEV webová služba na DEV hostu není nainstalovaná. Místní read-only kontrola 18. 12. potvrdila, že aktuální shell je na DEV hostu, služba `ppstudio-web` je neaktivní a port 3000 neposlouchá. Starší dokumentované časy pocházejí z doby, kdy nebylo ověřené stáří DEV DB kopie; nejsou převzaté jako baseline. Bez živé DEV aplikace a ověřené freshness bezpečné DB kopie nelze provést důvěryhodné benchmarky. Žádné PROD URL, databázový zápis, e-mail, Pushover ani marketingová událost nebyly vyvolány. Produkční build a Prisma DB příkazy nebyly spuštěny.

## Doporučené metriky pro OPT etapy

Vždy ukládat přesný base/head SHA, stejné vstupy, tool/config verze a prostředí. Pro změny kódu porovnávat CLOC podle modulů, jscpd produkci/testy zvlášť, Knip nálezy ručně rozdělené na potvrzené/false positive/neověřené, runtime cykly oddělené od type-only a AST žebříčky stejnou metodikou. Pro runtime měřit bundle JS/CSS per route, alespoň pět Lighthouse běhů desktop/mobil cold/warm, API alespoň 30 opakování s p50/p95/error rate, DB query count, React profiler a Matomo cold/warm/failover. Pro CI sledovat joby i kroky `npm ci`, build, TS6/7 a Playwright na shodných workflow podmínkách.

## Opakování

Na čistém checkoutu požadovaného SHA (výstupní adresář se vytvoří s UTC časem):

```bash
npm ci --prefix tools/audit --include=dev --ignore-scripts --no-audit --no-fund --registry="${PPSTUDIO_NPM_REGISTRY:-https://registry.npmjs.org/}"
bash scripts/audit/run-baseline.sh
```

Skript ověřuje SHA cloc 2.12, používá přesně připnuté Knip/jscpd/dependency-cruiser, vygeneruje JSON do unikátního `reports/optimization/YYYY-MM-DDTHH-MM-SSZ/` a provede lint, TS6/TS7 a cílené testy auditních metadat a AST metodiky. Pokud adresář už existuje, běh skončí chybou před zápisem reportů; lze zadat vlastní dosud neexistující cestu uvnitř `reports/optimization/`. Metadata rozlišují zdrojový kód od revize auditních nástrojů a jejich verzí. Při nečistém stromu nebo zadaném SHA odlišném od `HEAD` se uvede stav a `commitSha` zůstane `null`. Ověřený pokus znovu použít existující výstupní adresář byl odmítnut bez přepsání. Nespouští aplikační testy, build, Prisma, DB ani externí npm audit. Report je report-only.

## Stav OPT-00: NOT READY

Statická baseline a CI jsou připravené. Blokující body pro kompletní výchozí baseline: ověřitelná a izolovaná DEV webová aplikace není dostupná; chybí proto veřejná, rezervační, Matomo a laboratorní výkonnostní měření. Dále je třeba sladit/ověřit 17řádkový rozdíl testového CLOC výběru a potvrdit Knip/depcruise konfigurační parity s původním auditem. Žádná optimalizace OPT-01+ nebyla provedena.
