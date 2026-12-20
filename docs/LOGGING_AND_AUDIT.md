# Logování, audit a provozní diagnostika

Tento dokument je společný návrh a implementační reference pro logování v PP Studio. Popisuje cílové členění, ochranu údajů a postup změn. Neznamená, že jsou všechny navržené části už implementované. Aktuální inventář historicky zachycený při auditu admin logů je v [ADMIN_LOGS_AUDIT.md](ADMIN_LOGS_AUDIT.md); při implementaci se skutečný stav ověří proti kódu a schématu.

## Cíl

Umožnit odpovědět na tři odlišné otázky:

1. **Co se změnilo v business datech a kdo změnu provedl?** Doménový audit.
2. **Došlo k bezpečnostní události nebo pokusu o zneužití?** Bezpečnostní události.
3. **Proč selhal požadavek nebo provozní proces?** Provozní diagnostika.

Tyto účely se nemají směšovat v jedné univerzální tabulce. Záznamy se ukládají do DB jen tam, kde potřebují trvalou vazbu na business stav nebo strukturované vyhodnocení. Technické chyby a request diagnostika patří primárně do strukturovaných aplikačních logů a monitoringu.

## Současný základ

- Doménové audity jsou rozdělené do specializovaných modelů, například `BookingStatusHistory`, `BookingRescheduleLog`, `AvailabilityAuditEvent`, `AdminUserAuditEvent`, `ServiceChangeLog` a voucherových change logů.
- `BookingSubmissionLog` zachycuje veřejné pokusy o rezervaci, ale také přihlášení admina, aktivaci pozvánky, ověření voucheru a některé recovery události. Je tedy sdíleným provozním úložištěm pro více druhů událostí.
- Login používá hash IP a e-mailu a ukládá user agent. IP se neukládá jako čitelná adresa. Část neočekávaných chyb se zapisuje přes `console.error`; Next.js `instrumentation.ts` navíc poskytuje sanitizované `onRequestError` logy.
- V `BookingSubmissionLog` zatím není automatická retence; historický přehled zdrojů, přístupů a doporučení je v [auditu admin logů](ADMIN_LOGS_AUDIT.md).

Tento souhrn je orientační. Před každou implementační fází znovu ověřit konkrétní zapisovače, schéma a UI.

## Cílové členění

| Vrstva | Co patří dovnitř | Primární úložiště | Příklady |
| --- | --- | --- | --- |
| Doménový audit | Potvrzená změna business stavu, její aktér a bezpečné before/after | Specializované DB auditní modely, atomicky s business změnou | Přesun rezervace, změna dostupnosti, role admina, úprava voucheru |
| Bezpečnostní události | Login, neplatné přihlašovací údaje, blokace, aktivace pozvánky, podezřelý přístup | Samostatný DB model pro bezpečnostní události nebo ekvivalentní jasně oddělené úložiště | `LOGIN_FAILED`, `LOGIN_SUCCEEDED`, `RATE_LIMITED`, `ORIGIN_REJECTED` |
| Provozní diagnostika | Neočekávaná výjimka, selhání závislosti, selhání workeru, kontext konkrétního požadavku | Strukturovaný aplikační log a monitoring; DB pouze při konkrétní potřebě workflow | API 500, worker timeout, selhání zápisu do storage |
| Stavové/outbox záznamy | Stav doručení či práce, která se musí obnovit nebo zpracovat | Existující doménové tabulky/fronty | `EmailLog`, webhook eventy, worker heartbeat |

Nepřidávat centrální `AuditLog` ani event sourcing jen kvůli sjednocení vzhledu. Existující specializované audity zachovat, pokud plní doménový účel.

## Bezpečnostní události

Každý záznam má podle použitelnosti obsahovat:

- čas UTC, typ události a výsledek;
- stabilní, bezpečný kód důvodu;
- ID admin účtu, pokud je známé; pro neznámý účet jen pseudonymizovaný identifikátor;
- `requestId`/correlation ID, cestu bez query stringu a HTTP metodu, pokud událost vznikla v požadavku;
- pseudonymizovaný IP fingerprint a případně user-agent v omezené délce;
- minimální metadata potřebná pro bezpečnostní analýzu, bez těla požadavku.

Zaznamenávat alespoň úspěšné a neúspěšné přihlášení, rate-limit blokace, odmítnutí kontroly původu, nedostupný fingerprint a relevantní změny přístupu/session. Běžné chyby validace veřejných formulářů nejsou automaticky bezpečnostní incident; ukládají se jako doménový výsledek pouze tam, kde pomáhají diagnostice nebo ochraně před zneužitím.

Login události mají mít vlastní typovaný model/kontrakt. Nemají nadále používat `BookingSubmissionLog` jako dlouhodobý cílový model. Při přechodu zachovat čitelnost starých záznamů a jejich prefixů; nemažou se ani nepřepisují bez samostatného retenčního rozhodnutí.

## Politika IP adres

Výchozí politika je **neukládat plnou IP adresu do aplikační databáze**. Pro rate limit a korelaci bezpečnostních pokusů stačí stabilní pseudonymizovaný fingerprint. Tento záznam je stále citlivý pseudonymizovaný údaj, nikoli anonymní data.

- Nový fingerprint počítat pomocí HMAC-SHA-256 s vyhrazeným tajemstvím pro logování, odděleným od session secretů a hesel.
- Uložit verzi klíče/fingerprintu, například `keyVersion`, aby rotace tajemství měla plán a staré záznamy šly správně interpretovat.
- E-mail pro korelaci loginů zpracovávat samostatným HMAC fingerprintem; neukládat jej do event metadata ani log textu.
- Používat pouze důvěryhodně získanou klientskou IP z proxy konfigurace. Nevěřit libovolnému `X-Forwarded-For` od klienta.
- Plnou IP do DB přidat pouze při konkrétně schválené potřebě a s určeným účelem, rolovým přístupem a krátkou retencí. Pokud vyšetřování vyžaduje raw IP, preferovat přístupově omezený provozní log s nastaveným termínem mazání.
- Nikdy nevypisovat raw IP do chybových hlášek nebo veřejné analytiky.

Samotný hash bez tajemství je slabá ochrana proti slovníkovému zkoušení adres. Současné výpočty a existující záznamy se při implementaci posoudí zvlášť; změna algoritmu musí zachovat rate limit a nesmí předstírat zpětnou kompatibilitu fingerprintů.

## Provozní chyby a API požadavky

Strukturovaný error event má mít podle dostupnosti:

- `timestamp`, `severity`, stabilní `event`/`errorCode`;
- `requestId`, deployment ID, route template, metodu a status;
- bezpečně serializovaný typ chyby a stack trace v interním sinku;
- bezpečné doménové ID (například booking ID), jen když je nutné pro dohledání;
- informaci o závislosti/operaci (DB, e-mail provider, storage), ne tajemství.

Nezaznamenávat hesla, session/action tokeny, celé query stringy, těla požadavků, celé e-mailové adresy, poznámky klientů ani raw payloady providerů. Sanitizace musí proběhnout před serializací logu. Veřejná odpověď klientovi má zůstat obecná a případné `requestId` lze zobrazit pro podporu.

Neočekávané chyby zachytávat na společné infrastrukturní hranici (`instrumentation.ts:onRequestError`) a současně v doménové vrstvě tam, kde je nutná reakce nebo obnova. Nevytvářet druhý stejný záznam v každé vrstvě. Očekávané doménové odmítnutí (kolize slotu, neplatný voucher, invalidní formulář) není serverová chyba.

DB není výchozím místem pro každý API request. V DB zapisovat jen události, které mají auditní nebo workflow hodnotu; pro objemné technické diagnostiky použít strukturované logy/monitoring s omezenou retencí.

## Retence a přístup

Každá kategorie musí mít explicitní účel, vlastní retenční lhůtu, správce a přístupová pravidla. Nepoužívat jednu dobu retence pro business audit, bezpečnostní události a technické chyby. Konkrétní délky před implementací odsouhlasit s provozními a právními/účetními požadavky; návrhové rozsahy jsou v `ADMIN_LOGS_AUDIT.md` a nejsou automaticky schválenou politikou.

Retenční úklid musí být dávkový, měřitelný a nejprve mít dry-run/count režim. Musí cílit na konkrétní typ události a nesmí smazat audit business záznamu kvůli stáří sdílené tabulky. Při migraci historických dat zachovat dohledatelnost a ověřit případné FK vazby.

Technické/security záznamy s fingerprinty a metadata zpřístupnit pouze OWNER/omezeným provozním rolím. SALON read modely nesmí dostat fingerprinty, raw metadata ani technické stack traces. Každé rozšíření přístupu ověřit serverově, nikoli jen skrytím UI.

## Fáze implementace

1. **Inventura a kontrakty:** ověřit zapisovače, dashboard, přístupy a skutečné retention chování; definovat typované eventy a `requestId`.
2. **Bezpečnostní oddělení:** zavést cílový model pro auth/security události, migrovat login a související bezpečnostní zápisy z `BookingSubmissionLog`, včetně explicitního logování odmítnutého originu. Zachovat historické čtení.
3. **Fingerprinty:** přejít na dedikovaný verzovaný HMAC klíč; naplánovat rotaci a přechod rate-limitů bez náhlého vynulování ochrany. Rozhodnout, zda vůbec existuje případ pro krátkodobou raw IP.
4. **Provozní korelace:** sjednotit request ID a sanitizaci v `instrumentation.ts`, API routách a důležitých workerech. Zajistit, aby chyba logování sama neobsahovala citlivé hodnoty.
5. **Retence a monitoring:** schválit retenční tabulku po kategoriích, doplnit bezpečný dávkový úklid a alert na nefunkční logování / růst tabulek.
6. **Přechod a ověření:** ověřit OWNER/SALON autorizaci, chování při souběhu a výpadku DB, redakci tajemství a to, že selhání auditního zápisu nepřeruší nebezpečně business transakci. Otestovat DB migraci jen v izolované testovací DB.

Fáze lze dodat postupně. Před implementací DB modelu připravit návrh schématu, migrační/backfill plán, retenci a rollback postup; nikdy nemigrovat produkční data ad hoc.

## Kritéria hotového řešení

- Každý důležitý doménový přechod má atomický audit se správným aktérem.
- Auth/security eventy mají vlastní srozumitelný typ a nezapisují se do booking submission taxonomie.
- Požadavek lze propojit přes `requestId` mezi odpovědí, aplikačním logem a případnou DB událostí.
- Při logování se neobjeví hesla, raw tokeny, raw booking URL ani nadbytečné osobní údaje.
- IP politika je zdokumentovaná, fingerprint je oddělený od session secretů a rate limit funguje i při rotaci.
- Retence a role přístupu jsou definovány i ověřeny serverově.
- Výpadek log sinku je pozorovatelný a neodhalí citlivý obsah; kritické business změny nemohou proběhnout bez povinného auditu.
- Dashboard jasně odlišuje auditní historii, bezpečnostní události a provozní chyby.

## Související zdroje

- [Historický audit admin logů](ADMIN_LOGS_AUDIT.md)
- [Incidenty a provozní postupy](INCIDENTS.md)
- [Vývojová dokumentace: Next.js observability](DEVELOPMENT.md#dev-runtime-a-cache)
- [Bezpečnostní politika](../SECURITY.md)
