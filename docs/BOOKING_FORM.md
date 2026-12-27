# Rezervační formulář – současná implementace PP Studio

> Údaj o úplné kontrole proti `main` ve verzi **3.39.0** dne 2. 11. 2026 je historický kontrolní bod, nikoli potvrzení všech kontraktů po tomto datu. Při rozporu má přednost implementace a `prisma/schema.prisma`. Tento dokument popisuje veřejný formulář; správa a publikování termínů jsou v [AVAILABILITY_PLANNER.md](AVAILABILITY_PLANNER.md), celý životní cyklus rezervace a e-mailů v [BOOKING_FLOW.md](../BOOKING_FLOW.md).

## Cesty a vstupní data

- Stránka: `/rezervace` → `src/app/(booking)/rezervace/page.tsx`. Server načte `getPublicBookingCatalog()` a profil salonu a vykreslí [`booking-page.tsx`](../src/features/booking/components/booking-page.tsx). Bez služeb zobrazí kontaktní fallback. Pokud služby existují, formulář zůstává dostupný i bez slotů; po výběru služby bez vhodného času krok Termín nabídne kontakt, změnu služby a ceník. Prázdný katalog slotů zároveň zaznamená událost `Bez termínů`.
- Parametry: `?service=<slug>` předvybere službu (legacy slug trvale přesměruje na kanonický), `?voucher=<kód>` předvyplní kód voucheru a `?source=<zdroj>` určuje kontext vstupu. Povolené zdroje jsou `service_detail`, `service_catalog`, `price_list`, `homepage`, `voucher`, `contact`, `studio`, `faq`, `about`, `privacy_policy`, `terms_and_conditions`, `cancellation_policy`, `cancellation` (návrat ze stránky storna), `cancellation_unavailable` (přesměrování ze správy rezervace, pokud nelze otevřít storno formulář), `direct_booking` a `other`. Neznámý zdroj se změní na `direct_booking`. Stránka s query parametry má `noindex`.
- Zdroj dat je PostgreSQL: `ServiceCategory`, `Service`, `AvailabilitySlot`, `AvailabilitySlotService`, `Booking`, `SiteSettings`. Veřejné časy **nejsou kopie admin kalendáře**: počítají se z publikované dostupnosti, rezervací a aktuálních pravidel.

## Struktura formuláře a komponenty

### Obnova rozpracované rezervace

- Formulář průběžně ukládá službu, klíč termínu, jméno, e-mail a telefon do `sessionStorage` dané karty prohlížeče. Koncept je platný 30 minut od posledního uložení; prošlý nebo poškozený záznam se při načtení smaže. Poznámka a kód voucheru se neukládají.
- Před obnovou termínu se znovu načte katalog. Původní termín lze použít pouze mezi aktuálně dostupnými možnostmi včetně omezení služby, úklidu a obědové pauzy. Obnova čeká na katalog nejvýše 5 sekund. Při chybě nebo timeoutu se obnoví kontakty, termín se nevybere a formulář se odblokuje s oznámením, že je potřeba vybrat termín znovu. Pozdní odpověď už stav formuláře nemění; odpojení komponenty zruší časovač i aplikaci výsledku. Obnova vrací návštěvníka ke kontrole služby nebo termínu.
- Nový výběr služby v URL má přednost před uloženou službou; při obnovení stejného vstupního odkazu zůstává zachována i služba změněná ve formuláři. Voucher z URL se nadále ověřuje obvyklým způsobem. Úspěšné odeslání koncept smaže. Zakázané nebo plné úložiště neblokuje ruční vyplnění formuláře.

Čtyři fáze vyplývají z [`stepLabels`](../src/features/booking/components/booking-flow/helpers.ts): **Služba → Termín → Kontakt → Souhrn**. Kategorie je součást výběru služby, ne samostatný krok. Vše řídí [`booking-flow.tsx`](../src/features/booking/components/booking-flow.tsx) jako klientský wizard s `useActionState(createPublicBookingAction)`:

| Část | Implementace | Co zajišťuje |
| --- | --- | --- |
| Služba | [`service-step.tsx`](../src/features/booking/components/booking-flow/service-step.tsx), [`category-select.tsx`](../src/features/booking/components/category-select.tsx) | Kategorie, nabídka služby, délka a orientační cena, změna služby či předvýběr ze slugu |
| Termín | [`term-step.tsx`](../src/features/booking/components/booking-flow/term-step.tsx) | Doporučené časy, kalendář dostupných dní, filtr podle části dne s hranicí ve 12:00 pražského času, hodinové skupiny, fallback při nulové nabídce pro službu |
| Doporučení | [`suggested-slots.tsx`](../src/features/booking/components/suggested-slots.tsx) | Výběr a zobrazení podmnožiny vhodných časů (nejvýše čtyři na mobilu, šest na desktopu), nikoliv celá dostupnost |
| Kontakt | [`contact-step.tsx`](../src/features/booking/components/booking-flow/contact-step.tsx) | Jméno, e-mail, nepovinný telefon, poznámka, voucher; inline chyby, `aria-describedby`, focus |
| Souhrn / mobil | [`summary-sidebar.tsx`](../src/features/booking/components/booking-flow/summary-sidebar.tsx), [`sticky-cta.tsx`](../src/features/booking/components/sticky-cta.tsx) | Revize výběru, návrat k editaci, finální CTA „Odeslat rezervaci“ |
| Výsledek | [`booking-confirmation-panel.tsx`](../src/features/booking/components/booking-confirmation-panel.tsx) | Výsledek založení požadavku, kontakt a odkazy pro správu rezervace |

Stav UI drží zejména `currentCatalog`, `selectedCategoryKey`, `selectedServiceId`, `selectedDateKey`, `selectedTimeOptionKey`, kontakt, `voucherCode`, `appliedVoucherCode`, `voucherApplication` a `currentStep`. Změna služby ruší závislý výběr termínu a vyžaduje nové ověření voucheru. Výběr času **nerezervuje kapacitu** – rozhoduje až transakční submit.

## Výpočet dostupných časů

1. [`booking-availability-policy.ts`](../src/features/booking/lib/booking-availability-policy.ts) načte z `SiteSettings` rezervační okno `bookingMinAdvanceHours` a `bookingMaxAdvanceDays` (databázové defaulty 2 hodiny a 90 dní). Služba musí být aktivní, veřejně rezervovatelná a v aktivní kategorii. Slot musí mít stav `PUBLISHED`.
2. [`booking-availability-core.ts`](../src/features/booking/lib/booking-availability-core.ts) načte relevantní sloty, interní bloky `DRAFT`, aktivní rezervace a podklady pro optimalizaci. Interní blok vyloučí i začátek, jehož úklid do něj zasahuje; při přesunu se vlastní slot rezervace nepočítá jako překážka a délka úklidu se bere z uložené rezervace. Pro veřejné konflikty rezervací se používají `PENDING` a `CONFIRMED`; obsazený interval končí v `blockedUntil ?? scheduledEndsAt`. Kompatibilní sousední sloty se pro katalog mohou sloučit, ale jejich segmenty a původní `slotId` zůstávají sledovatelné.
3. Klient filtruje sloty podle vybrané služby: délka služby se musí vejít, `ANY` dovoluje obecnou nabídku a `SELECTED` vyžaduje vybranou službu v `allowedServiceIds`. [`booking-time-slots.ts`](../src/features/booking/lib/booking-time-slots.ts) skládá obvyklé kandidáty po **30 minutách** a výjimečné **15minutové** starty na hranách rezervací/úklidu a odvozeného oběda.
4. V projektu platí **jedna kapacita (`capacity=1`)**. Klientka vidí délku služby `durationMinutes`, ale při obsazenosti se respektuje také `cleanupMinutes` zaokrouhlené na čtvrthodiny. Nesmí vzniknout kolize v `startsAt → blockedUntil`.
5. [`filterTimeOptionsForAutoLunch`](../src/features/booking/lib/booking-time-slots.ts) odstraní časy, které by při aktivní politice znemožnily automatický oběd. `selectableTimeOptions` obsahuje jen nedisablované možnosti.
6. [`selectSuggestedSlots`](../src/features/booking/lib/booking-schedule-optimization.ts) mění jen výběr doporučení. V prázdném dni zachová první tři chronologické časy a zbývající vybere podle fragmentace, využitelnosti službami, úklidu, oběda a návaznosti; výsledek zobrazí chronologicky. Tím zůstávají první tři ze čtyř mobilních karet známé a čtvrtá i další desktopové karty mohou doporučit kvalitnější rozvrh. Úplná rezervovatelná nabídka kalendáře se nemění.

Přesná pravidla oběda: **45 minut**, začátky **11:00 až 13:00 po 15 minutách**, minimálně **5 hodin skutečného pracovního dne** v `Europe/Prague`; aktivace a pozice se počítají, oběd se nepersistuje jako slot nebo rezervace. Viz [SCHEDULE_OPTIMIZATION_MIGRATION.md](SCHEDULE_OPTIMIZATION_MIGRATION.md).

## Odeslání a validační kontrakt

HTML `<form action={formAction}>` odesílá kontaktní pole a skrytá pole `operationKey`, `serviceId`, `slotId`, `startsAt` a **ověřený** `voucherCode`. Zpracovává je [`create-public-booking.ts`](../src/features/booking/actions/create-public-booking.ts) se serverovým Zod schématem:

| Pole | Aktuální serverová podmínka |
| --- | --- |
| `operationKey` | Povinný UUID v4, stejný pro opakování jednoho požadavku |
| `serviceId`, `slotId` | Povinné, max. 64 znaků; skutečná existence/povolenost se znovu ověří |
| `startsAt` | Povinné; doména kontroluje platný čas, publikační pokrytí a kolize |
| `fullName` | 3–120 znaků a alespoň dvě písmena |
| `email` | Platná e-mailová adresa, max. 254 znaků |
| `phone` | Nepovinný, max. 32 znaků; zadaná hodnota musí projít `isValidClientPhoneInput` |
| `clientNote` | Nepovinná poznámka, max. 600 znaků |
| `voucherCode` | Nepovinný, max. 64 znaků; ověřuje se také serverově pro konkrétní službu |

- Klientská validace slouží pro UX; nesmí nahradit serverovou. Rate limit: **8 pokusů na IP / 10 minut** a **3 neúspěšné pokusy na e-mail / 10 minut**. Zapisuje se audit `BookingSubmissionLog`.
- [`createPublicBooking`](../src/features/booking/lib/booking-public.ts) ověřuje aktuální nastavení i voucher. Veřejný submit vždy předává `source: WEB`, `status: PENDING`, `allowManualOverride: false`.
- [`createBookingWithEngine`](../src/features/booking/lib/booking-public/engine.ts) uvnitř **Serializable transakce** znovu načte pravidla a službu, zamyká sloty/pokrytí, kontroluje kolize, kapacitu, oběd a vytvoří `Client`/`Booking`, historii, tokeny a `EmailLog`. Stale `slotId` není oprávnění k vytvoření rezervace.
- Nová veřejná rezervace je **`PENDING`**, ale již blokuje čas. Admin ji může následně potvrdit; `CONFIRMED` není automatický výsledek formuláře.
- Veřejně vložený voucher znamená **intended voucher**, ne okamžité `VoucherRedemption`. Hodnota se uplatní až v administraci při dokončení návštěvy. E-mailová fronta, stavové přechody, ICS a storno: [BOOKING_FLOW.md](../BOOKING_FLOW.md).
- Akviziční UTM/MTM cookie, Matomo a Meta Pixel sledují neosobní eventy; **kontakty, poznámky a raw tokeny neodesílat do analytiky**.

V Matomu v reportu **Chování → Události** použijte kategorii **Rezervace – část dne**. Původní rezervační události a cíl zůstávají v dosavadní kategorii a reportech.

| Akce | Co měří |
| --- | --- |
| Filtr zobrazen | Alespoň polovinu filtru ve viditelné části stránky, jednou za otevření formuláře včetně výchozího `Kdykoliv`; jde o expozici, ne o použití. Aktivace filtru také potvrzuje zobrazení. |
| Část dne změněna | Skutečnou změnu volby. Hodnota události je počet dostupných začátků pro vybranou službu napříč dny. |
| Bez výsledků | Změnu filtru, při níž nebyl k dispozici žádný odpovídající čas. |
| Čas vybrán podle filtru | Volbu času s aktivní částí dne a zdrojem `Doporučení` nebo `Kalendář`. |
| Dokončení rezervace podle filtru / Rezervace neúspěšná podle filtru | Výsledek pokusu po odpovědi serveru, přiřazený k filtru z okamžiku odeslání. Chyby mají obecné označení `Obsazenost`, `Validace` nebo `Server`. |

Pro srovnání voleb sledujte počet návštěv s událostí a členění podle zařízení. Jedna návštěva může obsahovat více voleb, takže součty podle filtru nelze přímo vykládat jako jeden konverzní trychtýř. Volba `Kdykoliv` u výběru času a rezervace zahrnuje i zákaznice, které filtr nepřepnuly.

## Chybové stavy a stale katalog

Formulář drží `PublicBookingActionState` (`idle/error/success/replayed`, `fieldErrors`, `errorCode`, `suggestedStep`, `confirmation`). Pokud se slot mezitím obsadí nebo změní, kódy `SLOT_UNAVAILABLE`, `SLOT_NOT_ALLOWED`, `SLOT_TOO_SHORT` a relevantní `BOOKING_CONFLICT` vyvolají [`availability-refresh.ts`](../src/features/booking/components/booking-flow/availability-refresh.ts) a [`refresh-public-booking-catalog.ts`](../src/features/booking/actions/refresh-public-booking-catalog.ts). UI aktualizuje katalog, zruší chybný čas a přejde ke kroku Termín. Po selhání refreshe dovolí opakování. Request ID a revize formuláře brání přepsání novějšího výběru zastaralou odpovědí.

Koncept uchovává klíč odeslání a příznak nejistého výsledku. Po odpovědi `replayed` nebo `IDEMPOTENCY_CONFLICT` zůstane odeslání zablokované i po obnovení platného konceptu. Výslovné zahájení nového požadavku vygeneruje nový klíč.

Změna slotů v adminu **neposílá okamžitý push do otevřené veřejné stránky**. Nový katalog vzniká při novém načtení; souběh je ošetřen při finálním serverovém zápisu. Pouhé klientské zobrazení dostupného času není garancí rezervace.

## Regresní scénáře a odkazy

1. Vstup se službou ze slugu/aliasu, změna kategorie a reset termínu.
2. Žádné služby / žádné publikované termíny / žádný vhodný termín pro službu.
3. Různé délky a cleanup, navazující sloty, čtvrthodinové hranice a DST.
4. `PENDING` a `CONFIRMED` již zabírají čas; dvě souběžná vytvoření nemohou obsadit stejný blok.
5. Stará klientská nabídka, kolize při odeslání a refresh bez ztráty kontaktu.
6. Voucher s jinou službou, oběd `AUTO/OFF`, přístupnost a mobilní sticky CTA.

Testy: [`tests/e2e/booking-flows.spec.ts`](../tests/e2e/booking-flows.spec.ts), [`tests/e2e/accessibility.spec.ts`](../tests/e2e/accessibility.spec.ts), testy v `src/features/booking/`.

**Kde co měnit:** UI v `booking-flow.tsx` a `booking-flow/*`; generování dostupnosti v `booking-availability-{policy,core}.ts` a `booking-time-slots.ts`; authoritative write v `create-public-booking.ts` a `booking-public/engine.ts`; správa publikovaných intervalů v [AVAILABILITY_PLANNER.md](AVAILABILITY_PLANNER.md).
