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
- `BookingSubmissionLog` zachycuje veřejné pokusy o rezervaci a historicky také přihlášení admina, aktivaci pozvánky a recovery události. Nové login, invite activation a recovery zápisy nyní používají `AdminSecurityEvent`; historické řádky zůstávají čitelné přes původní systémový přehled.
- Bezpečnostní události ukládají konkrétní klientskou IP získanou pouze z důvěryhodné proxy, přímo pro rate limit a omezený user agent. IP je dostupná jen OWNERovi a není součástí veřejných logů ani Pushover zpráv. Nová relace, čas posledního přihlášení a bezpečnostní záznam se ukládají v jedné transakci; aktivace pozvánky zapisuje audit atomicky s nastavením hesla a revokací relací. Zachycené serverové chyby se logují přes společný redigovaný zapisovač s `requestId`, bezpečným typem chyby a omezenými stack rámci. Next.js `instrumentation.ts` doplňuje sanitizované `onRequestError` záznamy pro nezachycené chyby.
- V `BookingSubmissionLog` zatím není automatická retence; historický přehled zdrojů, přístupů a doporučení je v [auditu admin logů](ADMIN_LOGS_AUDIT.md).

`AdminSecurityEvent` odděluje typ, výsledek, důvod, aktéra, e-mailovou adresu a user-agent a bezpečná metadata. OWNER systémový přehled zobrazuje jméno známého aktéra, konkrétní IP a e-mailovou adresu; SALON tyto bezpečnostní údaje nedostává. Přehled podporuje hledání podle e-mailu. Pushover upozornění e-mailovou adresu neobsahují. IP se používá přímo pro rate limit i v auditu. E-mailový limiter používá přímo normalizovanou e-mailovou adresu. `requestId` se generuje v Proxy pro dynamické requesty, vrací se v response headeru, ukládá do auth událostí a loguje jej `instrumentation.ts:onRequestError`.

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
- IP z důvěryhodné proxy a případně user-agent v omezené délce;
- minimální metadata potřebná pro bezpečnostní analýzu, bez těla požadavku.

Zaznamenávat alespoň úspěšné a neúspěšné přihlášení, rate-limit blokace, odmítnutí kontroly původu, nedostupnou důvěryhodnou identitu klienta a relevantní změny přístupu/session. Běžné chyby validace veřejných formulářů nejsou automaticky bezpečnostní incident; ukládají se jako doménový výsledek pouze tam, kde pomáhají diagnostice nebo ochraně před zneužitím.

Login události mají mít vlastní typovaný model/kontrakt. Nemají nadále používat `BookingSubmissionLog` jako dlouhodobý cílový model. Při přechodu zachovat čitelnost starých záznamů a jejich prefixů; nemažou se ani nepřepisují bez samostatného retenčního rozhodnutí.

## Politika IP adres

Bezpečnostní události ukládají konkrétní IP pro korelaci s CrowdStrike a firewallem. Nové auditní zápisy veřejné rezervace a ověřování voucheru ukládají konkrétní IP v `BookingSubmissionLog.ipAddress` a používají ji přímo pro rate limit. Historické zápisy bez adresy se nedoplňují. Adresa se získává z `X-Real-IP` přepsaného důvěryhodnou proxy a zobrazuje se v systémovém přehledu dostupném pouze OWNERovi.

- IP ukládat a používat přímo po ověření důvěryhodnosti proxy.
- Ověřený formát e-mailu umožňuje uložit normalizovanou adresu do pole `emailAddress`. Do metadat události ani textu diagnostických logů ji nevkládat.
- Používat pouze důvěryhodně získanou klientskou IP z proxy konfigurace. Nevěřit libovolnému `X-Forwarded-For` od klienta.
- Automatické mazání raw IP ani bezpečnostních událostí se nyní nezavádí.
- Nikdy nevypisovat raw IP do chybových hlášek nebo veřejné analytiky.

### Migrace a návrat k předchozí verzi

Migrace zachová historické sloupce `ipHash` a `emailHash` včetně dat a indexů. Nová aplikace je ignoruje. Prisma mapuje `sourceKey` na původní sloupce `RateLimitReservation.fingerprint` a `PushoverNotificationCooldown.sourceHash`. Sloupec `fingerprint` obsahuje přímo IP nebo normalizovaný e-mail. Pro potlačení duplicitních Pushover upozornění na e-mailový limit se do `sourceHash` ukládá HMAC-SHA256 normalizované adresy se samostatným prefixem a klíčem `ADMIN_SESSION_SECRET`. Rotace klíče může způsobit opakované upozornění v desetiminutovém okně.

Při návratu k předchozí verzi zastav web i worker a před jejich spuštěním ověř kompatibilitu všech migrací daného releasu podle postupu nasazení. Pro tuto migraci ponech nové sloupce i tabulku `AdminSecurityEvent` v databázi. Starší verze nové bezpečnostní události nezobrazí. Hashované a čitelné klíče se neshodují, takže po přepnutí verze v obou směrech se pokusy ani intervaly potlačení upozornění z druhého formátu nezapočítají.

## Provozní chyby a API požadavky

Strukturovaný error event má mít podle dostupnosti:

- `timestamp`, `severity`, stabilní `event`/`errorCode`;
- `requestId`, deployment ID, route template, metodu a status;
- bezpečně serializovaný typ chyby a stack trace v interním sinku;
- bezpečné doménové ID (například booking ID), jen když je nutné pro dohledání;
- informaci o závislosti/operaci (DB, e-mail provider, storage), ne tajemství.

Do aplikačních a chybových diagnostických logů nezaznamenávat hesla, session/action tokeny, celé query stringy, těla požadavků, celé e-mailové adresy, poznámky klientů ani raw payloady providerů. Výjimkou jsou strukturovaná pole `emailAddress` v bezpečnostních a rezervačních auditních modelech, která může načíst jen OWNER systémový přehled. Sanitizace diagnostických logů musí proběhnout před serializací. Veřejná odpověď klientovi má zůstat obecná a případné `requestId` lze zobrazit pro podporu.

Neočekávané chyby zachytávat na společné infrastrukturní hranici (`instrumentation.ts:onRequestError`) a současně v doménové vrstvě tam, kde je nutná reakce nebo obnova. Nevytvářet druhý stejný záznam v každé vrstvě. Očekávané doménové odmítnutí (kolize slotu, neplatný voucher, invalidní formulář) není serverová chyba.

DB není výchozím místem pro každý API request. V DB zapisovat jen události, které mají auditní nebo workflow hodnotu; pro objemné technické diagnostiky použít strukturované logy/monitoring. Automatická retence se nyní nezavádí.

## Retence a přístup

Každá kategorie musí mít explicitní účel, správce a přístupová pravidla. Retenční lhůty ani automatické mazání se nyní nezavádějí; jakékoli budoucí mazání bude vyžadovat samostatnou schválenou politiku.

Retenční úklid musí být dávkový, měřitelný a nejprve mít dry-run/count režim. Musí cílit na konkrétní typ události a nesmí smazat audit business záznamu kvůli stáří sdílené tabulky. Při migraci historických dat zachovat dohledatelnost a ověřit případné FK vazby.

### Retence a monitoring

Automatická retence se nyní nezavádí pro žádnou kategorii. Záznamy `EmailLog`, bezpečnostní události, doménové audity ani agregované velikostní vzorky monitoringu se automaticky nemažou. Čtecí report `npm run logs:retention:report` zůstává pouze diagnostický a nic nemaže. Pro `BookingSubmissionLog` počítá odděleně běžné záznamy starší 90 dní včetně úspěchů bez kódu, serverové chyby starší 12 měsíců a historické obnovy administrátorů starší 5 let.

Emailová retence se týká stavových řádků `EmailLog` (fronta, pokusy, doručení a provider metadata); návrhy samostatně zmiňovaly payloady a tracking snapshoty. Žádné lhůty pro ně nejsou aktivní.

Worker každých 15 minut odstraní nejvýše 500 pomocných záznamů `PushoverNotificationCooldown` starších než 24 hodin od posledního použití (`lastSentAt`). Úklid zahrnuje i starší formáty klíčů a nezasahuje do auditu.

Worker jednou denně sleduje velikost auditních tabulek. Po zhruba dvou týdnech pošle OWNERovi přes Pushover upozornění, pokud tabulka za poslední sledované období rostla v průměru alespoň o 100 MB denně a nejméně dvakrát rychleji než v předchozím období. Pro obě týdenní hranice lze použít vzorek až o dva dny starší a průměry se počítají podle skutečné délky období. Po chybě worker kontrolu zopakuje za hodinu. Stejná tabulka upozorní nejvýše jednou za 24 hodin. Selhání uložení login/invite bezpečnostního auditu vyvolá Pushover upozornění s hodinovým perzistentním omezením; při současném výpadku databáze se použije procesní nouzové omezení. Monitoring nesmaže ani neupraví logy ani své velikostní vzorky.

Technické/security záznamy s identifikátory a metadata zpřístupnit pouze OWNER/omezeným provozním rolím. SALON read modely nesmí dostat tyto identifikátory, raw metadata ani technické stack traces. Každé rozšíření přístupu ověřit serverově, nikoli jen skrytím UI.

## Fáze implementace

1. **Inventura a kontrakty:** ověřit zapisovače, dashboard, přístupy a skutečné retention chování; definovat typované eventy a `requestId`.
2. **Bezpečnostní oddělení:** zavedeno `AdminSecurityEvent` pro login, aktivaci pozvánky a offline recovery. Audit odmítnutého původu přihlášení ukládá nejvýše pět událostí za deset minut napříč instancemi a sdílí limit pouze s dalšími událostmi stejného typu. OWNER systémový přehled zobrazuje nový model i historické záznamy v `BookingSubmissionLog`. Historická data nebyla backfillována ani mazána.
3. **IP a e-mail:** login/invite události ukládají IP z důvěryhodné proxy a e-mail přímo; veřejný booking ukládá e-mail přímo. Obě hodnoty používají odpovídající limity a systémový přehled zpřístupňuje bezpečnostní údaje pouze OWNERovi.
4. **Provozní korelace:** `requestId` se generuje v Proxy pro dynamické routy, vrací se v response headeru a propisuje se do login/invite DB událostí, zachycených serverových chyb a `instrumentation.ts:onRequestError` logů. Samostatné worker běhy bez HTTP requestu používají vlastní provozní metadata bez correlation ID.
5. **Monitoring:** denní kontrola růstu tabulek a Pushover alerty jsou aktivní; automatická retence je odložena.
6. **Přechod a ověření:** ověřit OWNER/SALON autorizaci, chování při souběhu a výpadku DB, redakci tajemství a to, že selhání auditního zápisu nepřeruší nebezpečně business transakci. Otestovat DB migraci jen v izolované testovací DB.

Fáze lze dodat postupně. Před implementací DB modelu připravit návrh schématu, migrační/backfill plán a rollback postup; nikdy nemigrovat produkční data ad hoc.

## Kritéria hotového řešení

- Každý důležitý doménový přechod má atomický audit se správným aktérem.
- Auth/security eventy mají vlastní srozumitelný typ a nezapisují se do booking submission taxonomie.
- Požadavek lze propojit přes `requestId` mezi odpovědí, aplikačním logem a případnou DB událostí.
- Při logování se neobjeví hesla, raw tokeny, raw booking URL ani nadbytečné osobní údaje.
- IP politika je zdokumentovaná a limity podle IP používají adresu z důvěryhodné proxy.
- Automatická retence se neprovádí; přístup k raw IP a bezpečnostní historii se ověřuje serverově jako OWNER.
- Výpadek log sinku je pozorovatelný a neodhalí citlivý obsah; kritické business změny nemohou proběhnout bez povinného auditu.
- Dashboard jasně odlišuje auditní historii, bezpečnostní události a provozní chyby.

## Související zdroje

- [Historický audit admin logů](ADMIN_LOGS_AUDIT.md)
- [Incidenty a provozní postupy](INCIDENTS.md)
- [Vývojová dokumentace: Next.js observability](DEVELOPMENT.md#dev-runtime-a-cache)
- [Bezpečnostní politika](../SECURITY.md)
