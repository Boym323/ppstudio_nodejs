# Optimalizace dokončení rezervací

## Cesta návštěvníka

| Vstup | Chování | Co sledovat |
| --- | --- | --- |
| Úvodní stránka | Hlavní tlačítko otevře rezervaci. Doporučené služby odkazují na detail služby. | Aktivace hlavního tlačítka. |
| Ceník a detail služby | Při kliknutí u konkrétní služby zákazník naváže výběrem termínu. Ceník sleduje samostatně hlavní tlačítko, řádky a karty. | Aktivace podle umístění a služby, výběr termínu a případy nulové dostupnosti. |
| Termín a kontakt | Po výběru času zákazník doplní kontakt a zkontroluje souhrn. | Návštěvy s výběrem času, zahájením kontaktu a chybou pole. |
| Souhrn | Po úspěšném odeslání zákazník uvidí přijetí žádosti a informaci o následném finálním potvrzení. | Návštěvy s odesláním a vytvořením rezervace, konverze Matomo cíle 1. |

## Měření a interpretace

- `CTA / Detail služby klik` používá `stránka | karta | service-slug` pro katalog, doporučené služby homepage a voucherovou stránku; jedna aktivace odkazu = jedna událost, bez změny cílové URL nebo marketingové atribuce. Rezervační CTA nadále používá `CTA / Rezervace klik` a interní `source`.
- Nový dashboard odděluje kompletní návštěvnost Matomo od kohorty bez kombinace provider Facebook, Inc. a Linux. Jde o heuristiku, nikoli jistý důkaz robotů. Live diagnostika používá stejné pevné pražské datum, nejvýše 2×200 návštěv, unikátní ID a kontrolu součtů s raw i filtrovaným VisitsSummary; při nesouladu nezobrazí detail ani počet vyloučených jako potvrzený. Raw počet může zůstat dostupný samostatně. Všechny původní záznamy v Matomu zůstávají.
- Marketingový přehled zobrazuje souhrny všech vstupních stránek (včetně homepage, katalogu, ceníku a voucherů): návštěvy, zahájení, výběr času a vytvoření, deduplikované po návštěvě. Rozpad vstupů přímá rezervace / detail / ostatní se sčítá na celkový výsledek kampaně. Jde o nezávislé signály, nikoli sekvenční funnel, a historické zahájení zahrnuje i pasivní předvyplnění. Názvy kampaní v administračním API používají pouze explicitně evidované veřejné identifikátory `APPROVED_CAMPAIGNS`; nové názvy se přidávají po kontrole, jinak jsou společně skryty. Matomo stále uchovává všechny názvy. Webové zdroje zobrazují syntakticky validované domény bez cesty, portu, přihlašovacích údajů a IP; sociální sítě a vyhledávače používají seznam známých veřejných názvů. Marketingový přehled porovnává zdroje a kampaně raw/filtrované a návštěvy s MTM klíči nebo nerozbalenými `{{...` (včetně zkráceného začátku makra). Počítá návštěvy s parametrem ve viditelné zaznamenané URL, nikoli úplnost původního odkazu. Neznámé názvy kampaní agreguje bez zobrazení hodnot. Nevypisuje URL, IP, visitId ani hodnoty parametrů. Detail kampaně porovnává filtrované návštěvy s první zaznamenanou stránkou `/rezervace` a `/sluzby/<slug>` a následnými rezervačními událostmi v návštěvě. Jde o kohorty, nikoli kauzalitu nebo potvrzení externí atribuce.
- CTA diagnostika počítá návštěvy s daným proklikem, pozdější výběr času a vytvoření (pro CTA s veřejným slugem stejná služba). Návštěvy s opakovaným stejným CTA se deduplikují, různé CTA mohou patřit do téže návštěvy; poměry nelze sčítat. Prokliky na detail se spojují s pozdějším rezervačním CTA stejné služby. Neměřená historie detailového CTA není nula zájmu. Přesná korelace konkrétního dne a slotu zůstává další etapou.
- Pouze Matomo tracker (nikoli Google Ads ani obecná sanitizace URL) u jednoznačného `mtm_medium=paid_social` zachová `mtm_cid`, `mtm_adset`, `mtm_ad` pouze jednou uvedené, s pozorovaným formátem Meta ID `120` + 15 číslic nebo přesným odpovídajícím makrem `{{campaign.id}}`, `{{adset.id}}`, `{{ad.id}}`. Formát není ověření vlastnictví ID; jiné formáty se zatím nepovolují, obecný filtr a citlivé workflow zůstávají. Google Ads používá samostatný striktní builder pro všechny explicitní hodnoty `page_path` při inicializaci i SPA navigaci; tyto tři MTM klíče odstraní i v podobě maker. Běžné Google Ads atribuční parametry zůstávají pod původní sanitizací. Regresní test porovnává výstup obou builderů; automatické payloady externího SDK nebyly tímto testem ověřeny. Historické ztracené ID nelze obnovit. E2E ověřuje odeslané parametry ve stubu, nikoli uložení v Matomu. Samostatná atribuce reklam vyžaduje ověření živého API, případného zkrácení URL a bezpečné mapování reklamních entit (#183).
- Služba předvyplněna a zahájení rezervace jsou odlišné události; samotná inicializace stránky již neznamená zahájení. Playwright ověřuje označenou vstupní URL, katalog, detail, předvyplnění a následný výběr času v jednom stubovaném trackeru; skutečná atribuce na serveru Matomo musí být ověřena po nasazení.

- `CTA / Rezervace klik` má název ve formátu `stránka | umístění` a u odkazu na konkrétní službu veřejný slug jako třetí část. Jedna aktivace odkazu vyvolá jednu událost. Opakované aktivace uživatele se měří samostatně. Předvýběr služby má vlastní událost.
- `source=homepage` v rezervačním odkazu určuje interní vstup do rezervace. V Matomu má událost s akcí „Rezervace zahájena“ český název zdroje, například „Úvodní stránka“. Starší záznamy mohou používat anglický identifikátor, například `homepage`. Akvizice pracuje s označením externí kampaně nebo s odkazujícím webem.
- V administraci `bookingPageviews` počítá zobrazení stránky a `bookingActivity` počítá návštěvy s jednotlivými akcemi. Například návštěva může mít opakovaný výběr času a stále přispěje jednou k dané akci. Při souběhu historického a nového názvu určuje přesný počet segment se sjednocením akcí. Je-li segment nedostupný, použije se nejvyšší jednotlivá hodnota jako dolní mez a dashboard zobrazí upozornění na neúplný report.
- Dashboardové agregáty nevyžadují určené pořadí kroků. Pro míru dokončení konkrétní cesty nastav v Matomo sekvenci kliknutí, výběru termínu, kontaktu a vytvoření. Dokumentovaný kontrakt administračního API včetně kompatibilního `funnel` je v [API](API.md#get-apiadminanalytics).
- Po vydání porovnej stejně dlouhá období se stejnými dny v týdnu. Primární metrikou jsou konverze cíle 1 na návštěvu. V Matomo je cíl 1 navázaný na akci obsahující `Vytvořena` a započítává nejvýše jednu konverzi za návštěvu. Pro interpretaci porovnej mobil a desktop, dostupnost termínů, akviziční kanály a počty návštěv v jednotlivých krocích. Nově měřená umístění CTA sbírají srovnatelnou historii od prvního vydání změny.

## Historické marketingové přehledy (#182)

Administrace načítá na vyžádání posledních 7 nebo 30 celých kalendářních dní v Europe/Prague; dnešek není součástí intervalů, protože ještě není ukončený. Denní přehled zůstává beze změny včetně MTM a CTA. Historický report zahrnuje všechny vstupní stránky a používá agregované `VisitsSummary.get` a reporty `Referrers` v režimu `period=range`; nejde o vzorek Live ani součet unikátních osob. Pro každou z pěti kohort (raw, filtrovaná, zahájení, čas, vytvoření) ověří nadřazený součet návštěv, součet kanálů a součet příslušného rozpadu kampaní nebo pojmenovaných zdrojů. Neúplný rozpad vrací `null`, nikoli nulu; při chybě nebo nesouladu celkových počtů je celý historický report nedostupný. Historické zahájení může zahrnovat pasivní předvyplnění a jednotlivé kroky nejsou sekvenční funnel. Podíl vytvoření = návštěvy s událostí Vytvořena / filtrované návštěvy; nejde o počet rezervací ani přímo o cíl 1. Názvy kampaní používají stejný explicitní seznam jako denní report. Zdroje zahrnují kanály, pojmenované vyhledávače, sociální sítě a validované odkazující domény; kampaně jsou v tabulce zdrojů jedním kanálem a v samostatné tabulce podrobně, nesčítat obě tabulky. Při nulovém jmenovateli se procento nezobrazuje.

Na vyžádání se volá oddělené admin API, nejvýše 30 agregovaných požadavků v šesti vlnách po pěti, jednotlivý požadavek nejvýše 2,5 s a rozpočet reportu 12 s. Po první vlně pěti souhrnů se ověří jejich úplnost a vzájemné meze; při chybě se dalších 25 dotazů neodesílá. Pětiminutová procesová cache (nejvýše 8 úplných výsledků) je klíčovaná otiskem konfigurace a pevným rozsahem, neobsahuje URL návštěv, ID ani autentizační token. Pouze `ok` obnoví cache; `partial` a `error` se vrátí bez uložení a lze je hned znovu načíst. Předchozí kompletní výsledek se nepřepisuje neúplným; po expiraci se ale starý report nevydává jako aktuální. Souběžné požadavky stejného klíče sdílejí jeden běh v rámci procesu. Cache není sdílená mezi procesy a po restartu je prázdná. Den ani algoritmus rezervací nejsou tímto reportem ovlivněny. Dlouhodobý trend po dnech, vlastní interval, porovnání s předchozím intervalem a výsledky jednotlivých reklam nejsou součástí této etapy; reklamní ID řeší #183.

### Provozní akceptace historického reportu

Po nasazení kandidáta do izolovaného DEV/staging s oprávněným read-only Matomo reportingem otevřít přihlášenou administraci. Nepouštět testovací rezervace na produkci. V konzoli prohlížeče lze změřit autorizovaný endpoint bez kopírování session nebo API tokenu:

```js
for (const days of [7, 30]) {
  for (const attempt of [1, 2]) {
    const start = performance.now();
    const response = await fetch('/api/admin/analytics/marketing?days=' + days, { cache: 'no-store' });
    const data = await response.json();
    console.log({
      days, attempt, elapsedMs: Math.round(performance.now() - start),
      http: response.status, status: data.status,
      startDate: data.startDate, endDate: data.endDate, totals: data.totals,
      campaignsAvailable: Array.isArray(data.campaigns),
      sourcesAvailable: Array.isArray(data.sources),
    });
  }
}
```

První načtení měřit s prázdnou či přirozeně expirovanou aplikační cache (nejde nutně o studenou archivaci Matomo), druhé ihned. Očekávat HTTP 200, status ok, shodu s agregáty Matomo pro tentýž rozsah/segment, úplné kampaně a zdroje, první v rozpočtu 12 s plus HTTP režie a opakované výrazně rychlejší. Přesná data a latence zapsat do DokuWiki. Při partial/error ověřit okamžitou možnost nového pokusu, bez vynucení výpadku produkčního Matoma. Ověřit i denní widget, neautorizovaný 403 a neplatné období 400. Datum skutečného nasazení změny zahájení zaznamenat; porovnávat celé dny před a po něm odděleně a ověřit nové `Služba předvyplněna` versus historické `Služba vybrána | předvybraná`. Samotná absence nové události neprokazuje starou verzi. Bez ověřeného přechodu nelze interpretovat trend zahájení jako změnu zákaznického chování. Tato akceptace zatím není provedena.

## Kampaň `homepage`

Při kontrole 26. listopadu 2026 vrátil agregovaný report `Referrers.getCampaigns` za posledních 90 dní 166 návštěv kampaně `homepage`. Report vstupních stránek segmentovaný podle `referrerName==homepage` potvrdil jako vstup kořen `/` u všech 166 návštěv. Ve vzorku jednotlivých návštěv byly mezi referrery Google a Seznam i návštěvy bez referreru. Google nebo Seznam v referreru samy o sobě nedokládají placenou reklamu.

Matomo získává název kampaně z kampaní označených ve vstupní URL nebo přímo parametrem trackingového požadavku. Aplikační `source` se vytváří až v odkazu do `/rezervace`. Historický report první zaznamenané stránky kampaňové parametry nezachoval, proto z něj nelze určit konkrétní značku, odkaz ani platformu, která štítek `homepage` nastavila. V dashboardu zůstává mezi neurčenými kampaněmi. [Matomo Tracking API](https://developer.matomo.org/api-reference/tracking-api) · [Implementace klasifikace pro Matomo 5](https://github.com/matomo-org/matomo/blob/5.x-dev/plugins/Referrers/Columns/Base.php)

## Označování reklam a soukromí

- URL pageviewů zachovává atribuční a booking parametry. Parametry, jejichž klíče nebo hodnoty odpovídají známým osobním údajům, se vynechávají; tokenové self-service cesty používají šablonu. Referrer předávaný Matomu obsahuje jen schéma, host a případný port. Cesta, parametry i fragment se zahazují.
- Rezervační odkazy se měří pojmenovanými CTA událostmi. Tokenové stránky odesílají pouze schválené události se šablonou URL.

## Ověření změn

Před nasazením ověř homepage hero, ceník a detail služby. V požadavcích Matomo zkontroluj přesně jednu událost aktivace, reklamní značky a nepřítomnost citlivých dat v `url`, `urlref` a `_ref`. Na desktopu a mobilu projdi opravu neplatného e-mailu, souhrn a úspěšné odeslání. V testech používej izolovanou databázi a testovací režim doručování. Skutečný dopad na dokončené rezervace vyhodnoť z dat po vydání.
