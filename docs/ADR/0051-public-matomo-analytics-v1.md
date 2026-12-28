# 0051 Public Matomo Analytics v1

## Stav

Accepted

## Kontext

PP Studio potřebuje měřit návštěvnost veřejného webu, rezervační funnel a dokončené rezervace bez Google Analytics, session replay, heatmap nebo ukládání analytics dat do aplikační databáze. Admin nesmí být měřený a tracking nesmí posílat osobní údaje ani tokenové URL.

## Rozhodnutí

- Matomo je volitelně zapnuté přes `NEXT_PUBLIC_MATOMO_ENABLED=true`, `NEXT_PUBLIC_MATOMO_URL` a `NEXT_PUBLIC_MATOMO_SITE_ID`.
- Inicializace je v klientské komponentě `MatomoTracker`, vložené jen do veřejného `SiteShell`, který používají public a booking stránky, ne admin.
- `SiteShell` navíc před renderem kontroluje přítomnost admin session cookie `ppstudio-admin-session` a při aktivní admin session předá do `MatomoTracker` `disabled=true`, takže se Matomo nenačte ani na veřejných stránkách otevřených přihlášeným adminem.
- App Router klientské navigace se měří přes změny `pathname` a `searchParams`; první pageview posílá inicializační script a efekt ho neduplikuje.
- Tracking helper `trackMatomoEvent` je bezpečný no-op při SSR, chybějící konfiguraci nebo nedostupné `_paq`.
- Sanitizace zahazuje citlivé query parametry a rediguje tokenové self-service booking route na bezpečné placeholder path.
- Navigační guard při již načteném SDK sledujícím History API provede citlivý přechod jako full document navigation před změnou URL. E2E ověřuje tuto hranici nezávislým lokálním SDK mockem; pozorované URL se ukládají do `sessionStorage`, aby se kontrola zachovala přes navigaci dokumentu.
- Admin, API a Next internals Matomo vůbec neinicializují. Tokenové self-service booking route neinicializují analytická SDK; storno a správu rezervace měří pouze bezpečné serverové eventy přes Matomo Tracking API.
- Pageview `/rezervace` měří návštěvu stránky. Aktivní rezervaci, kontaktní milníky a jejich interpretaci popisuje [konverzní přehled](../CONVERSION_OPTIMIZATION.md). [Rezervační formulář](../BOOKING_FORM.md) popisuje měření filtru.

## Ověření voucheru

Na `/vouchery/overeni` zůstávají externí SDK vypnutá. Klient posílá přes Matomo Tracking API jeden pageview se statickou cestou bez query a fragmentu. Při přítomnosti parametru `code` přidá jednou událost `Voucher` / `Otevření přes QR`, pokud požadavek nepochází z ručního odeslání formuláře. Formulář přidává vlastní `tracking_source=manual`; ruční odeslání nepřidává nový pageview ani QR event. Vytištěné QR odkazy dál používají původní URL s `code` bez změny.

Události `Ověření zahájeno`, `Ověření úspěšné` a `Ověření neúspěšné` mají kategorii `Voucher` a název `Veřejná stránka` nebo `Rezervační formulář`. Veřejná stránka vyhodnocuje výsledek serverové validace. Rezervace měří skutečné požadavky po prodlevě při psaní a zahazuje zastaralé odpovědi. Při předvyplnění přes `?voucher=` posílá události přes Tracking API se statickou cestou `/rezervace`. Běžný formulář používá frontu `_paq`.

Pageview a události voucheru používají shodné Matomo `_id` a řadí se do jedné klientské fronty, takže souběžné requesty nezakládají samostatné návštěvy. ID se převezme z existujícího `_pk_id.<siteId>.*` cookie; pokud chybí, vznikne náhodné ID uložené pouze v `sessionStorage` aktuálního tabu. Cookie ani ID se Matomu nepředává jako cookie; Tracking API dostává pouze `_id`. Přímé POST požadavky vynechávají referrer a přihlašovací údaje. Existující `mtm_consent_removed` opt-out požadavky zastaví. Kód, stav voucheru ani důvod odmítnutí se do Matoma neposílají. Při vypnutém měření nebo admin session se požadavky neposílají.

Serverové události správy rezervace zachovávají statickou URL, `ca=1`, timeout 350 ms a žádné opakování. Pokud požadavek nese existující Matomo visitor cookie, Tracking API obdrží její validní `_id`; při opt-out cookie se event neodešle. Bez dostupného visitor cookie zůstává akce bez identity a nevytváří záměrný nový klientský identifikátor.

Cíl ID 2 „Otevření voucher QR“ zůstává založený na přesné shodě události `Voucher` / `Otevření přes QR`; jeho konfigurace se touto změnou nemění.

## Self-service storno a změna termínu (2026-12)

- Platné načtení klientským JavaScriptem, odeslání formuláře a dokončení operace používají serverové eventy; event otevření se neposílá při neplatném, expirovaném nebo nepoužitelném tokenu. Událost otevření potvrzuje validní načtení klientským JavaScriptem, ne osobní otevření klientkou; scanner schopný spouštět JavaScript ji může vytvořit. Opakované načtení stránky se počítá jako další otevření.
- Kategorie a akce: `Rezervace / Storno otevřeno|Storno odesláno|Storno dokončeno` a `Správa rezervace / Změna termínu otevřena|Změna termínu odeslána|Změna termínu dokončena`. Výběr data a času na správě zůstává `Správa rezervace / Datum vybráno` a `Správa rezervace / Čas vybrán` se stávajícím názvem.
- U otevření, odeslání a dokončení je název původní termín načtený z DB/úspěšného výsledku doménové operace a formátovaný `DD.MM.YYYY HH:mm` v `Europe/Prague`. Po přesunu se použije hodnota před přesunem. Dokončení se odešle až po DB commitu; opakovaný storno token již úspěšný výsledek nevrátí a zastaralá revize přesunu neprojde.
- Požadavek je POST na `matomo.php`, používá `ca=1`, statickou URL `https://ppstudio.cz/_analytics/booking-management`, bez refereru, visitor ID, `idgoal`, klientského tokenu nebo osobních údajů. Matomo nedostupnost ani timeout (350 ms) operaci nezastaví; aplikace neopakuje request ani neloguje payload.
- `ca=1` označuje custom action bez pageview a požadavek nevytváří konverzní goal. Matomo Tracking API ukládá event jako akci návštěvy; malý vliv několika provozních eventů na souhrnné návštěvy a návštěvníky je přijatelný vzhledem k nízkému počtu storen a přesunů. Neposílá se campaign ani referrer, takže se operace nepřisuzuje marketingové kampani. Nevytváří se speciální segment ani jiné nastavení Matomo.
- Dokončení storna nemění historii cíle `Rezervace vytvořena`; dokončení změny termínu nespouští nový goal. Produkční přístup a retence Matomo se touto změnou nemění.

## Matomo Goal

Goal se nastaví ručně v Matomo, ne přes API:

- název: `Rezervace vytvořena`
- trigger: `custom event`
- category: `Rezervace`
- action: `Vytvořena`

## Dopady

- Nezavádí se nová npm závislost.
- Analytics výpadek nesmí rozbít web ani rezervační flow.
- Do Matomo se neposílají jména, e-maily, telefony, poznámky, booking tokeny ani raw citlivé URL.
- Tokenové manage/storno/action route zůstávají mimo pageview reporting, takže případné self-service eventy nejsou navázané na raw tokenovou URL.
