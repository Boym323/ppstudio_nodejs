# CI baseline pro OPT-15 (#203)

## Výchozí běh před reportovacím krokem

Měření pochází z úspěšného CI běhu #1663, první pokus, na commitu `0e43c66aa230786cd4f880a8a221d10c3d958081` dne 19. 12. 2026.

| Metrika | Hodnota |
| --- | ---: |
| CI wall time, první pokus | 5 min 23 s |
| Součet 13 jobů | 28 min 24 s |
| npm cache hit | 13/13 jobů (100 %) |
| Neúspěšné joby | 1/13; `e2e mobile (mobile-safari)` při opakovaném pokusu uspěl |

Jeden neúspěšný E2E job z jediného běhu nestačí ke spolehlivému určení false failure rate. Příčina ani charakter selhání se proto nepředpokládají. Studený běh cache v tomto vzorku chybí.

## Měření reportovacího kroku

Lokální reprodukce připnutých nástrojů na tomto commitu trvala 68 sekund včetně instalace nástrojů do dočasného npm exec prostředí. Nejde o CI wall time a nelze ji přímo porovnat s hosted runnerem. První post-change CI běh musí potvrdit skutečný overhead, wall time, job-minuty, cache a opakovaná selhání.

Do získání těchto dat zůstávají všechny stávající CI joby a check names beze změny. Reportovací krok i jeho výstupy jsou informativní; historické nálezy ani libovolné LOC limity CI neblokují.

CI před reportem vygeneruje Prisma klienta, aby Knip mohl vyhodnotit jeho importy. jscpd a Dependency Cruiser generovaného klienta z měření vynechávají. Dependency Cruiser běží bez konfiguračních pravidel a souhrn uvádí počty modulů a závislostí.
