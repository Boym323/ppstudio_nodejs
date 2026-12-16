# Booking Flow

Tento dokument popisuje veřejnou rezervaci, self-service správu rezervace a navázané side-effecty.

Bezpečnostní invariant veřejných rezervačních odkazů: neplatný, nesprávného typu, vypršelý, použitý nebo revokovaný token vrací pouze obecný stav a zprávu, bez osobních údajů, identifikátoru rezervace a odkazu na její administrační detail. Platný token zachovává dosavadní potvrzovací workflow.

## Veřejný booking flow

Hlavní route:

- `/rezervace`

UI průchod:

1. výběr kategorie
2. výběr služby
3. výběr termínu
4. kontakt a odeslání

Detail současné implementace formuláře (kroky, komponenty, pole, validace a chyby): [docs/BOOKING_FORM.md](docs/BOOKING_FORM.md). Pro správu dostupnosti v adminu a její vazbu na veřejnou nabídku viz [docs/AVAILABILITY_PLANNER.md](docs/AVAILABILITY_PLANNER.md).

Implementace UI:

- [src/features/booking/components/booking-flow.tsx](src/features/booking/components/booking-flow.tsx#L1)

## Data pro booking

Katalog stojí na:

- `ServiceCategory`
- `Service`
- `AvailabilitySlot`
- `AvailabilitySlotService`
- `SiteSettings`

Booking se nabízí jen pokud:

- služba je `isActive=true`
- služba je `isPubliclyBookable=true`
- kategorie služby je aktivní
- slot je publikovaný a kapacitně dostupný
- termín se vejde do booking policy okna

`cleanupMinutes` neprodlužuje klientce viditelnou délku služby, ale interně blokuje navazující čas přes `blockedUntil`.

## UTM a zdroj rezervace

Při vstupu na web se může zapsat cookie `ppstudio-booking-acq`.

Ukládá:

- `utm_source` nebo `mtm_source`
- `utm_medium` nebo `mtm_medium`
- `utm_campaign` nebo `mtm_campaign`
- externí referrer host

Při vytvoření rezervace se propíše do `Booking`:

- `acquisitionSource`
- `acquisitionReferrerHost`
- `acquisitionUtmSource`
- `acquisitionUtmMedium`
- `acquisitionUtmCampaign`

## Odeslání veřejné rezervace

Server action:

- [src/features/booking/actions/create-public-booking.ts](src/features/booking/actions/create-public-booking.ts#L1)

Flow:

1. validace formuláře přes Zod
2. hash IP a e-mailu pro audit/rate limit
3. kontrola počtu pokusů v `BookingSubmissionLog`
4. načtení acquisition cookie
5. delegace do booking engine
6. zapsání auditního výsledku

Rate limiting:

- max 8 pokusů na IP za 10 minut
- max 3 neúspěšné pokusy na e-mail za 10 minut

## Booking engine

Implementace:

- [src/features/booking/lib/booking-public/engine.ts](src/features/booking/lib/booking-public/engine.ts#L1)

Engine uvnitř transakce řeší:

- načtení služby
- lock konkrétního slotu
- validaci skutečného časového pokrytí
- vytvoření nebo update `Client`
- vytvoření `Booking`
- nastavení snapshotů:
  - jméno
  - e-mail
  - telefon
  - název služby
  - cena
  - délka
  - cleanup
- vytvoření booking tokenů
- vytvoření email outbox záznamů

## E-mailové side-effecty

Implementace:

- [src/features/booking/lib/booking-public/notifications.ts](src/features/booking/lib/booking-public/notifications.ts#L1)

Po vytvoření rezervace se typicky založí:

- klientský potvrzovací nebo pending e-mail
- admin notifikace o nové rezervaci

Použité tokeny:

- `RESCHEDULE`
- `CANCEL`
- pro pending schvalování také `APPROVE` a `REJECT`

## Stavy rezervace

`BookingStatus`:

- `PENDING`
- `CONFIRMED`
- `CANCELLED`
- `COMPLETED`
- `NO_SHOW`

Typický veřejný flow:

- nová rezervace vznikne jako `PENDING` nebo `CONFIRMED` podle pravidel domény
- po potvrzení může klientka používat self-service odkazy
- po zrušení nebo uzavření se self-service omezuje podle typu akce

## Self-service správa rezervace

Route:

- `/rezervace/sprava/[token]`

Použití:

- klientka mění termín
- UI pracuje nad bezpečným tokenem, ne nad přihlášením

Token:

- je uložen jako `BookingActionToken` typu `RESCHEDULE`
- raw token je jen v URL/e-mailu

## Self-service storno

Route:

- `/rezervace/storno/[token]`

Token:

- `BookingActionToken` typu `CANCEL`

Doména kontroluje:

- platnost tokenu
- stav rezervace
- storno okno podle `SiteSettings.bookingCancellationHours`

## E-mail action flow

Route:

- `/rezervace/akce/[intent]/[token]`

Použití:

- approve/reject flow z provozního e-mailu

Používá tokeny:

- `APPROVE`
- `REJECT`

## ICS pro klientku

Potvrzovací e-mail po stavu `CONFIRMED`, e-mail po změně termínu a oznámení změny služby přikládají jeden `.ics` soubor. Veřejný ICS endpoint ani token typu `CALENDAR` se nepoužívají.

Při změně služby v administraci je výchozí volba **Informovat klientku e-mailem**. Změna a oznámení se uloží atomicky; worker poté doručí šablonu `booking-service-changed-v1` s novou službou, aktuální cenou a časem návštěvy. Individuální cena zůstává zachovaná. Klientka dostane funkční odkazy pro správu a storno; příloha zachová UID rezervace a obsahuje nový konec služby bez úklidu. U čekající rezervace zůstane stav čekající a kalendářová událost je `TENTATIVE`.

Bez e-mailu klientky nebo při vypnutí oznámení se změna uloží bez zprávy. Náhled nezakládá e-maily ani tokeny. Odesílání a opakované odeslání kontrolují aktuálnost služby, času, stavu, ceny a generace komunikace. Podrobnosti viz [ADR 0100](docs/ADR/0100-admin-booking-service-change-v1.md).


## Audit a observability

Auditní modely:

- `BookingSubmissionLog`
- `BookingStatusHistory`
- `BookingRescheduleLog`
- `EmailLog`

Booking flow navíc posílá bezpečné analytics eventy:

- Matomo
- Meta Pixel
- volitelně Google Ads a Clarity page instrumentation

Do analytics se neposílá:

- jméno
- e-mail
- telefon
- poznámka
- raw token

## Související dokumenty

- [ARCHITECTURE.md](ARCHITECTURE.md)
- [docs/BOOKING_FORM.md](docs/BOOKING_FORM.md)
- [docs/AVAILABILITY_PLANNER.md](docs/AVAILABILITY_PLANNER.md)
- [ENVIRONMENT.md](ENVIRONMENT.md)
- [TROUBLESHOOTING.md](TROUBLESHOOTING.md)
- [docs/ADR/0025-public-booking-flow-v2.md](docs/ADR/0025-public-booking-flow-v2.md)
- [docs/ADR/0031-owner-bookings-ics-feed-v1.md](docs/ADR/0031-owner-bookings-ics-feed-v1.md)
