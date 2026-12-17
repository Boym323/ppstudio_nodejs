# API Reference

Praktická reference hlavních HTTP endpointů v PP Studio aplikaci.

Tento dokument není kompletní seznam každé interní route, ale je zdrojem pravdy pro veřejné a provozně důležité endpointy, které:
- používá monitoring nebo externí integrace,
- čte admin UI přes `fetch`,
- mají samostatný bezpečnostní nebo provozní kontrakt.

Pro přesný runtime kontrakt je vždy rozhodující implementace route handleru v `src/app/api/**/route.ts`.

## Přehled

| Endpoint | Metoda | Přístup | Účel |
| --- | --- | --- | --- |
| `/api/health/live` | `GET` | veřejný | Liveness webového procesu bez DB operací |
| `/api/health` | `GET` | veřejný | Lehký readiness check webu a DB |
| `/api/health/diagnostics` | `GET` | owner session | Detailní stav workeru, fronty, incidentů a releasu |
| `/api/calendar/owner.ics?token=...` | `GET` | veřejný přes tajný token | Owner-only Apple/ICS subscription feed |
| `/api/auth/login` | `POST` | veřejný | Admin login handler se session cookie |
| `/api/auth/logout` | `POST` | admin session | Admin logout handler |
| `/api/admin/analytics` | `GET` | admin-only (`OWNER`, `SALON`) | Agregovaná Matomo dashboard data |
| `/api/admin/bookings/search` | `POST` | admin-only (`OWNER`, `SALON`) | Našeptávání hledání v rezervacích |
| `/api/admin/vouchers/lookup` | `POST` | admin-only (`OWNER`, `SALON`) | Lookup voucheru pro admin workflow |
| `/api/admin/users/resend-invite` | `POST` | admin-only (`OWNER`) | Znovuodeslání admin pozvánky |
| `/api/webhooks/resend` | `POST` | veřejný webhook | Zpracování Resend email eventů |

## `GET /api/health`

Účel:
- veřejný readiness endpoint pro monitoring
- provádí právě jeden rychlý DB check (`SELECT 1`)
- nečte e-mailovou frontu ani incidenty a nezveřejňuje release metadata

Přístup:
- veřejný

Vstup:
- bez request body

Odpověď:
- HTTP status:
- `200`: web i DB jsou připravené
- `503`: DB není dostupná
- hlavičky:
- `Cache-Control: no-store`
- `Content-Type: application/json`
- při nedostupné DB obsahuje `error: { code: "DATABASE_UNAVAILABLE" }`; kód je stabilní a endpoint nikdy nevrací raw zprávu databázového driveru
- shape odpovědi při běžném běhu:

```json
{
  "status": "ok"
}
```

Poznámky:
- veřejná odpověď je záměrně stabilní a minimální
- chyba DB vrací pouze `error.code="DATABASE_UNAVAILABLE"`, nikdy driver text

Implementace:
- [src/app/api/health/route.ts](../src/app/api/health/route.ts#L1)

## `GET /api/health/live`

Bez-DB liveness probe ověřuje jen to, že webový proces obsluhuje HTTP. Vždy vrací `200` a `{ "status": "ok" }`; používá jej release helper při čekání na otevření listeneru.

## `GET /api/health/diagnostics`

Detailní původní health snapshot (DB, worker, fronta, delivery incidenty, časy a release identita) je dostupný pouze přihlášenému ownerovi. Bez session vrací `401`, jiné admin roli `403`. Není určen pro anonymní uptime monitoring.

## `GET /api/calendar/owner.ics?token=...`

Účel:
- read-only owner calendar feed pro Apple Calendar subscription a jiné ICS klienty

Přístup:
- veřejný endpoint, ale jen přes tajný token v query parametru `token`
- bez tokenu nebo s neplatným tokenem vrací `404`

Vstup:
- query parametr `token`

Odpověď:
- HTTP status:
- `200`: vrací `.ics` obsah
- `404`: neplatný nebo chybějící token
- hlavičky při úspěchu:
- `Content-Type: text/calendar; charset=utf-8`
- `Content-Disposition: inline; filename="owner-bookings.ics"`
- `Cache-Control: private, no-store`
- `X-Robots-Tag: noindex, nofollow, noarchive`
- obsah:
- pouze potvrzené owner bookingy
- feed je read-only export, aplikace zůstává source of truth

Implementace:
- [src/app/api/calendar/owner.ics/route.ts](../src/app/api/calendar/owner.ics/route.ts#L1)

## `POST /api/auth/login`

Účel:
- form POST handler pro admin přihlášení

Přístup:
- veřejný endpoint

Vstup:
- `Content-Type: multipart/form-data` nebo běžný HTML form submit
- pole:
  - `email`
  - `password`
  - volitelně `next`

Odpověď:
- validuje payload
- aplikuje server-side rate limit nad hashovanou IP a hashovaným e-mailem
- po úspěchu nastaví admin session cookie
- odpověď není JSON, ale redirect
- redirecty:
- úspěch: `303` na owner nebo salon admin home, případně na bezpečný `next`
- chyba payloadu: `303` na `/admin/prihlaseni?error=invalid_payload`
- špatné přihlašovací údaje: `303` na `/admin/prihlaseni?error=invalid_credentials`
- rate limit: `303` na `/admin/prihlaseni?error=rate_limited`

Bezpečnostní pravidla:
- request musí projít stejným `Origin` a důvěryhodným hostem jako admin origin; cross-origin submit končí redirectem na `/admin/prihlaseni?error=origin_check_failed`
- `next` musí začínat `/admin`
- `next` nesmí být externí URL ani obsahovat `\\`

Implementace:
- [src/app/api/auth/login/route.ts](../src/app/api/auth/login/route.ts#L1)

## `POST /api/auth/logout`

Účel:
- logout handler pro admin session

Přístup:
- admin session

Bezpečnostní pravidla:
- request musí projít stejným `Origin` a důvěryhodným hostem jako admin origin
- cross-origin submit vrací `403` a session cookie se nemaže

Vstup:
- bez request body

Odpověď:
- smaže admin session cookie nastavením `maxAge: 0`
- vrací `303` redirect na `/admin/prihlaseni`

Poznámky:
- endpoint nevrací JSON
- používá stejnou cookie konfiguraci jako login/session vrstva

Implementace:
- [src/app/api/auth/logout/route.ts](../src/app/api/auth/logout/route.ts#L1)

## `GET /api/admin/analytics`

Účel:
- admin-only JSON endpoint pro dashboard widget `Výkon webu`

Přístup:
- vyžaduje admin session
- povolené role: `OWNER`, `SALON`

Vstup:
- bez request body

Odpověď:
- HTTP status:
- `200`: úspěch i bezpečný fallback při interním problému reportingu
- `403`: bez session nebo bez povolené role
- shape odpovědi při `403`:

```json
{
  "status": "error",
  "message": "Do teto sekce maji pristup jen prihlaseni admin uzivatele."
}
```

- shape odpovědi při `200`:

```json
{
  "reportingStatus": "ok",
  "periodLabel": "Dnes",
  "visits": 123,
  "conversions": 4,
  "conversionRate": 3.25,
  "topSource": "Instagram",
  "sources": [],
  "bookingPageviews": 0,
  "bookingActivity": {
    "started": 0,
    "service": 0,
    "term": 0,
    "contact": 0,
    "submitted": 0,
    "created": 0
  },
  "funnel": {
    "viewed": 0,
    "service": 0,
    "term": 0,
    "contact": 0,
    "submitted": 0,
    "created": 0
  },
  "contactStepQuality": {
    "started": 0,
    "fieldFocus": 0,
    "fieldInputStarted": 0,
    "fieldError": 0,
    "focusRate": 0,
    "inputRate": 0,
    "errorRate": 0
  }
}
```

Poznámky:
- při nedostupném Matomo reportingu endpoint vrací bezpečný fallback a HTTP `200`. Částečný report zachovává dostupná data.
- endpoint nesmí vracet PII ani `token_auth`
- Reporting API posílá `token_auth` pouze v těle serverového POST požadavku; URL obsahuje jen parametry reportu. Jednotlivé upstream požadavky se nesdílejí přes fetch cache, zatímco endpoint dashboardu zachovává vlastní `revalidate = 300`.
- route má `revalidate = 300`

Vysvětlení polí:
- `marketingDiagnostics.details.bookingSequence` (pokud dostupné): denní doložená posloupnost šesti kroků (`steps.opened`, `service`, `time`, `contact`, `submitted`, `created`) na filtrovaných Live návštěvách, každá nejvýše jednou v každém kroku. `candidateVisits` zahrnuje návštěvy s rezervačním signálem, `invalidVisits` neplatné pořadí nebo neúplné pozice stránek (nezapočítají se), `unlinkedVisits` návštěvy s nenavázaným krokem a `prefilledVisits` doložená předvyplnění (ne nutně ruční volba). Kroky musejí být doloženy v pořadí Matomo v jednom pageview a pro stejnou službu; nepřeskakují se. Žádné URL, slugs, časové hodnoty ani ID návštěv se nevracejí. Úplnost jednotlivých událostí nelze prokázat ani při nulových `invalidVisits` a `unlinkedVisits`. Zobrazují se pouze pozorované počty bez procent sekvenčních přechodů a míry opuštění; nejde o kauzální odpad ani počty DB rezervací. Samostatný historický report zůstává nezávislými agregáty.
- `marketingDiagnostics.details.metaAds` (pokud dostupné): denní agregáty kandidátních Meta návštěv, `coverage` (raw/filtrované a přiřazené raw/filtrované), `campaigns`, `adsets`, `ads` a `unassigned` (důvody nepřiřazení). Každý řádek obsahuje schválený popisek, raw počet a filtrovaný `total` s počty návštěv, zahájení, výběru času a vytvoření. Jedna návštěva je přiřazena nejvýše jedné reklamě; jednotlivé úrovně se nesčítají. Pouze úplná trojice ID z první zaznamenané URL s ověřenými rodiči a potvrzenou, neduplicitní pozicí zobrazení 1. Nejde o ověření původu kliknutí ani konverzi Meta Ads. Žádná surová ID či URL nejsou součástí tohoto rozpadu. Při neúplné denní Live kohortě není rozpad dostupný. Viz `docs/CONVERSION_OPTIMIZATION.md`.
- `reportingStatus`: stav Matomo reportingu. `ok` znamená validní data. Stav `partial` označuje výpadek reportu rezervačního cíle, událostí či zobrazení nebo chybějící sjednocený počet událostí. Při chybějícím sjednoceném počtu se použije nejvyšší známý počet z jednoho řádku jako dolní mez. Ostatní stavy označují fallback nebo nedostupný reporting.
- Při výpadku `Goals.get` API vrací `bookingGoalAvailable: false`. Pole `conversions` a `conversionRate` pak obsahují zástupné nuly a dashboard obě hodnoty zobrazí jako nedostupné.
- Při `bookingEventsAvailable: false` obsahují `bookingActivity` a `contactStepQuality` zástupné nuly. Dashboard v takovém případě zobrazí upozornění a příslušné metriky skryje.
- `bookingPageviews` je počet zobrazení stránky rezervace včetně URL s koncovým lomítkem. Při `bookingPageviewsAvailable: false` obsahuje zástupnou nulu a dashboard označí údaj jako nedostupný.
- `bookingActivity` uvádí počty návštěv s jednotlivými událostmi v kategorii Matomo `Rezervace`. Kroky mají samostatné agregáty a mohou se překrývat.
- `funnel` zachovává původní kontrakt pro stávající klienty. `viewed` odpovídá `bookingActivity.started`, při nule přebírá `bookingPageviews`. Ostatní hodnoty přebírá z `bookingActivity`. Kompatibilní pole je přítomné i v odpovědi s nulovým fallbackem.
- `periodLabel`: lidský popisek období, za které jsou čísla počítaná.
- `visits`: počet návštěv ve sledovaném období.
- `conversions`: počet konverzí Matomo Goal `idGoal=1` ve sledovaném období.
- `conversionRate`: konverzní poměr Matomo Goal `idGoal=1`; při chybějící zpracované metrice se dopočítá z návštěv a konverzí cíle.
- `topSource`: hlavní zdroj návštěv v business-friendly názvu.
- `sources`: detailnější rozpad návštěv a skutečných konverzí Goal `idGoal=1` podle zdrojů; nejde o poměrový odhad.
- `contactStepQuality.started`: kolikrát uživatelka vstoupila do kontaktního kroku.
- `contactStepQuality.fieldFocus`: kolikrát dostalo fokus první relevantní kontaktní pole.
- `contactStepQuality.fieldInputStarted`: kolikrát uživatelka skutečně začala psát do kontaktního pole.
- `contactStepQuality.fieldError`: kolikrát se v kontaktním kroku objevil field-level error.
- `contactStepQuality.focusRate`, `inputRate`, `errorRate`: odvozené procentuální metriky kvality kontaktního kroku.

Implementace:
- [src/app/api/admin/analytics/route.ts](../src/app/api/admin/analytics/route.ts#L1)

## `GET /api/admin/analytics/marketing?days=7`

Samostatný historický report načítaný až na vyžádání. Vyžaduje session role `OWNER` nebo `SALON`; odpověď má `Cache-Control: private, no-store`. Parametr `days` musí být právě jednou uvedené `7` nebo `30`. Nepovoluje libovolné segmenty, datum ani rozsah. `403` bez oprávnění, `400` neplatné období, `503` neočekávaná chyba, `200` strukturovaný report včetně označeného výpadku dat.

```json
{
  "days": 7,
  "startDate": "2026-12-09",
  "endDate": "2026-12-15",
  "status": "ok",
  "totals": { "label": "Celkem", "rawVisits": 20, "filteredVisits": 18, "started": 7, "timeSelected": 5, "created": 2 },
  "campaigns": [],
  "sources": [{ "label": "Přímý vstup", "rawVisits": 20, "filteredVisits": 18, "started": 7, "timeSelected": 5, "created": 2 }]
}
```

Datum je inkluzivní a používá poslední ukončené pražské dny. `totals`, `campaigns`, `sources` jsou `null` při neověřené úplnosti; `[]` je platný prázdný rozpad. `status=partial` zachovává validní celkové počty, ale nejméně jeden rozpad není ověřen; `status=error` znamená nedostupné celkové počty. Události jsou nezávislé počty návštěv ve filtrované kohortě, nikoli sekvenční funnel ani počet osob. Historické zahájení zahrnuje starší pasivní předvyplnění. Výsledky kampaní jsou pro všechny vstupní stránky, ne pouze `/rezervace`. Nefiltrované a filtrované počty i jejich rozpady se kontrolují proti `VisitsSummary.get`; žádné Live záznamy, hodnoty MTM, IP nebo tokeny se nevracejí. Po neplatných souhrnech se zbývající rozpady nenačítají. Pouze kompletní výsledek se ukládá do samostatné pětiminutové procesové cache; neúplný report lze okamžitě načíst znovu. Souběžné požadavky stejného klíče v jednom procesu se sdílejí. Podrobnosti viz `docs/CONVERSION_OPTIMIZATION.md`.

## Interní Admin API

Následující endpointy jsou aktivně používané admin UI, ale jejich kontrakt je internější než u čistě veřejných integračních route. Dokumentujeme je proto hlavně kvůli bezpečné údržbě a provozu.

## `POST /api/admin/bookings/search`

Účel:
- admin-only lookup endpoint pro našeptávání v seznamu rezervací

Přístup:
- vyžaduje admin session
- povolené role: `OWNER`, `SALON`
- vyžaduje same-origin admin request

Vstup:
- JSON body `{ "query": "..." }`; `query` má minimálně 2 znaky, maximálně 80

Odpověď:
- HTTP status:
- `200`: vždy vrací JSON se `suggestions`, i když je dotaz nevalidní
- `403`: bez session nebo bez povolené role
- shape odpovědi při `200`:

```json
{
  "status": "success",
  "suggestions": [
    {
      "value": "Jana Novakova",
      "label": "Jana Novakova",
      "detail": "Klientka",
      "kind": "client"
    }
  ]
}
```

Poznámky:
- `kind` je jedno z `client`, `contact`, `service`
- při contact-like dotazu může vracet i e-mail nebo telefon
- endpoint je read-only a neprovádí žádnou mutaci URL ani DB
- odpověď vždy nese `Cache-Control: private, no-store`

Vysvětlení polí:
- `suggestions`: seřazený seznam návrhů pro našeptávač.
- `value`: hodnota, která se po výběru použije do inputu nebo filtru.
- `label`: hlavní text zobrazený v seznamu návrhů.
- `detail`: doplňkový popisek, který pomáhá rozlišit stejně vypadající návrhy.
- `kind=client`: návrh podle jména klientky.
- `kind=contact`: návrh podle e-mailu nebo telefonu.
- `kind=service`: návrh podle názvu služby.

Implementace:
- [src/app/api/admin/bookings/search/route.ts](../src/app/api/admin/bookings/search/route.ts#L1)

## `POST /api/admin/vouchers/lookup`

Účel:
- lookup voucheru pro admin completion panel a další voucher-aware workflow

Přístup:
- vyžaduje admin session
- povolené role: `OWNER`, `SALON`
- `POST` navíc vyžaduje same-origin admin request

Vstup:
- JSON body `{ "voucherCode": "..." }`

Odpověď:
- HTTP status:
- `200`: voucher nalezen
- `400`: neplatný nebo chybějící kód
- `403`: bez session, bez povolené role nebo u `POST` neprojde kontrola původu
- `404`: voucher neexistuje
- shape odpovědi při úspěchu:

```json
{
  "status": "success",
  "voucher": {
    "code": "ABCD-1234",
    "type": "VALUE",
    "typeLabel": "Hodnotový poukaz",
    "status": "ACTIVE",
    "statusLabel": "Aktivní",
    "remainingValueCzk": 1500,
    "serviceNameSnapshot": null,
    "servicePriceSnapshotCzk": null
  }
}
```

Poznámky:
- endpoint vrací efektivní voucher status, ne jen raw DB hodnotu
- `remainingValueCzk` je vyplněné jen pro hodnotové poukazy
- odpověď vždy nese `Cache-Control: private, no-store`

Vysvětlení polí:
- `voucher.code`: normalizovaný kód voucheru uložený v systému.
- `voucher.type`: interní typ voucheru, typicky `VALUE` nebo službový voucher.
- `voucher.typeLabel`: lidský český popisek typu voucheru pro UI.
- `voucher.status`: efektivní provozní stav voucheru po započtení pravidel jako expirace.
- `voucher.statusLabel`: lidský český popisek efektivního stavu voucheru.
- `voucher.remainingValueCzk`: zbývající hodnota v Kč; dává smysl jen u hodnotového voucheru.
- `voucher.serviceNameSnapshot`: název služby navázaný na voucher v okamžiku jeho vytvoření.
- `voucher.servicePriceSnapshotCzk`: uložená cena navázané služby v okamžiku vytvoření voucheru.

Implementace:
- [src/app/api/admin/vouchers/lookup/route.ts](../src/app/api/admin/vouchers/lookup/route.ts#L1)

## `POST /api/admin/users/resend-invite`

Účel:
- owner-only endpoint pro znovuodeslání admin pozvánky

Přístup:
- vyžaduje same-origin admin request
- vyžaduje admin session role `OWNER`

Vstup:

```json
{
  "userId": "admin_user_id"
}
```

Odpověď:
- HTTP status:
- `200`: pozvánka znovu odeslaná
- `400`: nevalidní payload
- `403`: neprojde kontrola původu nebo session/role
- `404`: uživatel neexistuje
- `500`: selže příprava nebo odeslání pozvánky

- shape odpovědi při úspěchu:

```json
{
  "status": "success",
  "message": "Pozvanka byla znovu odeslana. Zkontrolujte i slozku spam nebo hromadne."
}
```

Poznámky:
- endpoint interně refreshuje invite stav, vystaví nový token a odešle email
- při neočekávané chybě posílá owner system error alert

Vysvětlení polí:
- `status=success`: pozvánka byla znovu připravená a email odešel do delivery flow.
- `status=error`: akce se nepovedla a `message` popisuje důvod pro UI.
- `message`: uživatelsky čitelná hláška určená pro admin rozhraní.

Implementace:
- [src/app/api/admin/users/resend-invite/route.ts](../src/app/api/admin/users/resend-invite/route.ts#L1)

## `POST /api/webhooks/resend`

Účel:
- webhook endpoint pro Resend email eventy

Přístup:
- veřejný endpoint určený pouze pro Resend
- request musí nést hlavičky:
  - `svix-id`
  - `svix-timestamp`
  - `svix-signature`

Vstup:
- raw request body od Resend webhooku
- hlavičky `svix-id`, `svix-timestamp`, `svix-signature`

Odpověď:
- HTTP status:
- `200`: validní event zpracovaný
- `400`: chybí webhook hlavičky nebo selže verifikace podpisu
- `413`: raw body překročilo limit 256 KiB
- `503`: webhook je vypnutý, protože chybí `RESEND_WEBHOOK_SECRET`
- shape odpovědi:

```json
{
  "status": "ok",
  "matched": true,
  "ignored": false
}
```

Další možné odpovědi:

```json
{
  "status": "invalid"
}
```

```json
{
  "status": "disabled"
}
```

Poznámky:
- payload se čte streamovaně nejvýše do 256 KiB a verifikuje se nad přesnými raw bytes
- `Content-Length` slouží jen k rychlému odmítnutí; limit se vždy kontroluje i při čtení streamu
- eventy se párují přes `EmailLog.providerMessageId`
- endpoint je integrační vrstva; business výsledek se propsá do email tracking stavu v aplikaci

Vysvětlení polí:
- `status=ok`: webhook prošel ověřením a endpoint event zpracoval.
- `status=invalid`: request neměl validní podpis nebo povinné webhook hlavičky.
- `status=disabled`: webhook processing je vypnutý, protože chybí `RESEND_WEBHOOK_SECRET`.
- `matched`: jestli se příchozí event podařilo napárovat na existující `EmailLog`.
- `ignored`: event byl sice validní, ale záměrně nevedl ke změně stavu, například protože nebyl relevantní.

Implementace:
- [src/app/api/webhooks/resend/route.ts](../src/app/api/webhooks/resend/route.ts#L1)

## Co tu záměrně není

V repu existují i další route handlery a interní admin pomocná API. Ne všechny mají být považované za veřejně dokumentovaný integrační kontrakt.

Typicky sem nespadají:
- interní admin lookup endpointy
- route handlery používané jen konkrétní klientskou komponentou
- endpoints, jejichž kontrakt je zatím záměrně interní a může se rychle měnit

Když se z interní route stane provozně důležitý nebo integrační kontrakt, doplň ji i sem.
