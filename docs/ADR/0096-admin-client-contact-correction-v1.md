# ADR 0096: Admin oprava kontaktu klientky v1

## Kontext

V provozu se může stát, že klientka zadá překlep v e-mailu nebo telefonu. Dosavadní cesta přes přímou úpravu databáze byla zbytečně riziková a neodpovídala běžnému workflow salonu. Samotný profil klientky navíc nestačí, protože aktivní rezervace a navazující booking e-maily používají snapshot polí na `Booking`.

## Rozhodnutí

- Detail klientky v adminu dostává kompaktní formulář `Upravit kontakt` v kartě `Kontakt`.
- Pouze tato výslovná CRM akce opravuje hlavní kontakt klientky. Kontakt zadaný při ruční rezervaci platí pro její booking snapshot a profil nepřepisuje.
- Server action `updateClientContactAction` validuje e-mail a telefon, vyžaduje admin oprávnění pro aktuální oblast a odmítne duplicitní `Client.email`.
- CRM akce vyžaduje aktuální revizi profilu a zamkne řádek klientky; ruční rezervace existující profil také zamkne a ověří revizi z formuláře. Souběžná změna proto buď uloží rezervaci podle načteného profilu, nebo se zastaralý formulář bezpečně odmítne.
- Úprava zapisuje `Client.email` a `Client.phone`.
- Stejná transakce propíše opravené pole do aktivních rezervací klientky ve stavech `PENDING` a `CONFIRMED` pouze tehdy, pokud jejich snapshot stále odpovídá předchozí hodnotě hlavního kontaktu; odlišný jednorázový kontakt rezervace zachová.
- Dosud neclaimnuté a dosud nezkoušené čekající e-mail logy k těmto aktivním rezervacím lze přesměrovat na nový `recipientEmail`. Zmrazený nebo dříve zkoušený požadavek se neaktualizuje ani nepoužije v nové komunikační generaci; bezpečný nový požadavek vzniká samostatně. Odeslané zprávy ani historii se zpětně nemění.
- Každý propis kontaktu do aktivní rezervace vytváří auditní záznam v `BookingStatusHistory` (`reason: Kontakt klientky upraven`) s metadaty původního a nového kontaktu.

## Alternativy

- Upravit jen `Client`: zamítnuto, protože potvrzení, remindery a self-service e-maily čtou booking snapshot.
- Přidat obecný editor rezervace: odloženo, protože aktuální potřeba je provozní oprava kontaktu a detail klientky je přirozené místo pro CRM data.
- Řešit pouze přes Prisma Studio: zamítnuto pro běžný provoz, protože je to příliš technické a náchylné k omylu.

## Důsledky

- Běžnou opravu překlepu lze udělat bez DB zásahu.
- Historické uzavřené rezervace zůstávají auditně beze změny.
- Aktivní rezervace mají dohledatelnou stopu kontaktové změny v auditní historii rezervace.
- Již odeslané e-mail logy se nemění; případné opakované odeslání potvrzení zůstává samostatné rozhodnutí.
- Ruční rezervace zachová jméno, e-mail i telefon v booking snapshotu včetně prázdného e-mailu, ale sama nemění hlavní kontakt ani interní poznámku existujícího profilu. Oprava profilu probíhá samostatně přes CRM.

## Stav

Schváleno.
