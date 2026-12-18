# 0053 Server-side Matomo Reporting v1

## Stav

Nahrazeno: serverové Matomo reportování bylo odstraněno spolu se sekcí `Výkon webu`; veřejné klientské měření se řídí ADR 0051.

## Kontext

Admin dashboard potřebuje číst agregovaná analytics data z Matomo Reporting API, ale klientský tracking používá jen veřejné `NEXT_PUBLIC_MATOMO_*` hodnoty. Reporting API vyžaduje `token_auth`, který nesmí být dostupný v browser bundle ani v prezentačních komponentách.

## Rozhodnutí

- Server-side Reporting API wrapper je v `src/lib/analytics/matomo.ts` a používá `import "server-only"`.
- Konfigurace je oddělená od klientského trackingu: `MATOMO_URL`, `MATOMO_SITE_ID`, `MATOMO_AUTH_TOKEN`.
- Wrapper volá metody `VisitsSummary.get`, `Goals.get`, `Actions.getPageUrls`, `Events.getAction`, `Referrers.getReferrerType`, `Referrers.getCampaigns`, `Referrers.getSearchEngines` a `Referrers.getSocials` s parametry `idSite`, `period=day`, `date=today`, `format=JSON` a `token_auth`; goal a zdrojové reporty používají booking cíl `idGoal=1` a report `Actions.getPageUrls` si navíc říká o `flat=1`, aby šly bezpečně sečíst všechny varianty `/rezervace?...`.
- Pro sekci zdrojů rezervací wrapper navíc volá `Referrers.getCampaigns`; pokud kampaně nejsou dostupné, používá `Referrers.getReferrerType`.
- Jednotlivé Reporting API požadavky jsou POST s `token_auth` pouze v těle a `cache: "no-store"`; normalizovaná agregace dashboardu se na serveru sdílí přes Next `unstable_cache` po 300 sekundách. Klíč obsahuje jen SHA-256 otisk URL, site ID a tokenu, nikoli samotný token. Neplatný/úplně nedostupný report se neukládá jako úspěšný výsledek; health sonda je vždy živá.
- Každý request má limit 2,5 s a celé sestavení reportu 5 s. Časový limit požadavek abortuje; timeout vrací bezpečný stav chyby.
- Každá metoda validuje svůj payload: požadovaná pole, řetězcový label, konečné nezáporné počty a sazbu v rozsahu 0–100. Validní nula zůstává dostupnou nulou; chybějící pole, chybný JSON/tvar a HTTP/autentizační chyba jsou nedostupné.
- DTO nese dostupnost návštěv, cíle, pageviewů, eventů, souhrnných zdrojů a detailů zdrojů. API a UI zobrazí nedostupné metriky jako „Nedostupné“, ne jako nulu; konverzní míra vyžaduje dostupný cíl i nenulový počet návštěv. Úplná ztráta dat má stav `error`, částečná dostupnost `partial`; auth/lockout health může mít `blocked`.
- `getDashboardAnalytics()` skládá návštěvy, booking funnel a konverze odděleně: `conversions` a `conversionRate` bere z Matomo Goal `idGoal=1`, zatímco `funnel.viewed` bere z pageview `/rezervace` (`Actions.getPageUrls`) a kroky `service`, `term`, `contact`, `submitted`, `created` z klientských eventů. Event `Rezervace / Vytvořena` je technický konec funnelu, nikoli autoritativní goal metrika.
- Reporting navíc samostatně počítá `contactStepQuality` z eventů `Kontakt zahájen`, `Kontakt pole fokus`, `Kontakt pole vyplnění začátek` a `Kontakt pole chyba`, aby dashboard odlišil hlavní funnel od detailní kvality kontaktního kroku.
- `sources` zachovává validní součty nadřazených referrer typů při nedostupném detailu a označí rozpad jako neúplný; detail se použije pouze při souhlasících počtech návštěv i konverzí. Nedostupný nadřazený report nezobrazí žebříček. Konverze u zdrojů jsou skutečné goal metriky pro `idGoal=1`, nikoli odhad rozdělený podle návštěvnosti.

## Dopady

- Nepřidává se žádná npm závislost.
- Reporting token se spravuje jako serverový secret a nesmí se objevit v `NEXT_PUBLIC_*` proměnných.
- Dashboard může při částečném výpadku zobrazit validní agregace a označit chybějící skupiny. Při úplném výpadku nebo timeoutu zobrazí stav nedostupnosti. Produkční sběr událostí a inicializace trackerů tím nejsou měněny.
