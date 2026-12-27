# Optimalizace dokončení rezervací

## Cesta návštěvníka

| Vstup | Chování | Co sledovat |
| --- | --- | --- |
| Úvodní stránka | Hlavní tlačítko otevře rezervaci. Doporučené služby odkazují na detail služby. | Aktivace hlavního tlačítka. |
| Ceník a detail služby | Při kliknutí u konkrétní služby zákazník naváže výběrem termínu. Ceník sleduje samostatně hlavní tlačítko, řádky a karty. | Aktivace podle umístění a služby, výběr termínu a případy nulové dostupnosti. |
| Termín a kontakt | Po výběru času zákazník doplní kontakt a zkontroluje souhrn. | Návštěvy s výběrem času, dosažením kroku kontaktu, skutečným zahájením a platným kontaktem. |
| Souhrn | Po úspěšném odeslání zákazník uvidí přijetí žádosti a informaci o následném finálním potvrzení. | Návštěvy s odesláním a vytvořením rezervace, konverze Matomo cíle 1. |

## Měření a interpretace

- `CTA / Detail služby klik` používá `stránka | karta | service-slug` pro katalog, doporučené služby homepage a voucherovou stránku; jedna aktivace odkazu = jedna událost, bez změny cílové URL nebo marketingové atribuce. Rezervační CTA nadále používá `CTA / Rezervace klik` a interní `source`.
- Pouze Matomo tracker (nikoli Google Ads ani obecná sanitizace URL) u jednoznačného `mtm_medium=paid_social` zachová `mtm_cid`, `mtm_adset`, `mtm_ad` pouze jednou uvedené, s pozorovaným formátem Meta ID `120` + 15 číslic nebo přesným odpovídajícím makrem `{{campaign.id}}`, `{{adset.id}}`, `{{ad.id}}`. Formát není ověření vlastnictví ID; jiné formáty se zatím nepovolují, obecný filtr a citlivé workflow zůstávají. Google Ads používá samostatný striktní builder pro všechny explicitní hodnoty `page_path` při inicializaci i SPA navigaci; tyto tři MTM klíče odstraní i v podobě maker. Běžné Google Ads atribuční parametry zůstávají pod původní sanitizací. Regresní test porovnává výstup obou builderů; automatické payloady externího SDK nebyly tímto testem ověřeny. Historické ztracené ID nelze obnovit. E2E ověřuje odeslané parametry ve stubu, nikoli uložení v Matomu. Samostatná atribuce reklam vyžaduje ověření živého API, případného zkrácení URL a bezpečné mapování reklamních entit (#183).
- Služba předvyplněna a zahájení rezervace jsou odlišné události; samotná inicializace stránky již neznamená zahájení. Playwright ověřuje označenou vstupní URL, katalog, detail, předvyplnění a následný výběr času v jednom stubovaném trackeru; uložení a atribuci událostí ověř přímo v Matomu.

- `CTA / Rezervace klik` má název ve formátu `stránka | umístění` a u odkazu na konkrétní službu veřejný slug jako třetí část. Jedna aktivace odkazu vyvolá jednu událost. Opakované aktivace uživatele se měří samostatně. Předvýběr služby má vlastní událost.
- `source=homepage` v rezervačním odkazu určuje interní vstup do rezervace. V Matomu má událost s akcí „Rezervace zahájena“ český název zdroje, například „Úvodní stránka“. Starší záznamy mohou používat anglický identifikátor, například `homepage`. Akvizice pracuje s označením externí kampaně nebo s odkazujícím webem.
- Kontaktní milníky v kategorii `Rezervace`: `Kontaktní krok dosažen` = dosažení kroku 3 s platně vybraným termínem, nikoli fyzická viditelnost; `Vyplňování kontaktu zahájeno` = první neprázdná změna jména, e-mailu, telefonu nebo poznámky (i před volbou služby/času; bez služby má název `bez-sluzby`); `Kontaktní údaje platné` = první klientsky platné jméno a e-mail a případný platný telefon po zadávání, dosažení kroku 3 nebo aktivaci platného souhrnu/odeslání. Platnost kontaktu je nezávislá na dostupnosti a voucheru; neznamená serverové potvrzení. Tři milníky nejvýše jednou za instanci formuláře s aktuálním slugem služby; návraty ani změna služby/termínu je neopakují. Historická akce `Kontaktní pole zahájeno` zachovává samostatné pevné názvy `e-mail` a `telefon` a rozšiřuje je o `jméno` a `komentář` (poznámka k rezervaci). Jednou za pole při první neprázdné změně, bez hodnot; telefon a poznámka jsou nepovinné a jejich absenci nepovažuj za odchod. Diagnostiku polí vyhodnocuj odděleně od hlavního funnelu: počet návštěv s jednotlivými poli, ne povinnou posloupnost. Fokus a automatická obnova draftu nejsou zahájením; obnovený platný kontakt může dosáhnout platnosti bez nového zahájení. Souhrn je volitelný. Meta Pixel a cíl 1 (akce `Vytvořena`) zůstávají beze změny. Nový název zahájení úmyslně odděluje historii `Kontakt zahájen`, která zahrnovala i fokus; nové milníky vyhodnocuj od nasazení podle unikátních návštěv, ne součtů eventů. Historické počty polí posuzuj s ohledem na původní rozsah sledování a deduplikaci.

- Po vydání porovnej stejně dlouhá období se stejnými dny v týdnu. Primární metrikou jsou konverze cíle 1 na návštěvu. V Matomo je cíl 1 navázaný na akci obsahující `Vytvořena` a započítává nejvýše jednu konverzi za návštěvu. Pro interpretaci porovnej mobil a desktop, dostupnost termínů, akviziční kanály a počty návštěv v jednotlivých krocích. Nově měřená umístění CTA sbírají srovnatelnou historii od prvního vydání změny.

### Srovnání po úpravě deduplikace

Od nasazení může klesnout počet změn služby, kliknutí na doporučení a zobrazení doporučení při obnově konceptu. Při srovnání podílu kliknutí na doporučené termíny před a po nasazení zohledni změnu čitatele i jmenovatele. Zobrazení doporučení znamená vykreslení responzivní sady. Viditelnost tlačítek v kalendáři má vlastní měření. Pro hlavní cestu používej počet návštěv s jednotlivými akcemi. Při předvýběru z URL může návštěvnice přejít rovnou k termínu bez ruční volby služby.

## Kampaň `homepage`

Při kontrole 26. listopadu 2026 vrátil agregovaný report `Referrers.getCampaigns` za posledních 90 dní 166 návštěv kampaně `homepage`. Report vstupních stránek segmentovaný podle `referrerName==homepage` potvrdil jako vstup kořen `/` u všech 166 návštěv. Ve vzorku jednotlivých návštěv byly mezi referrery Google a Seznam i návštěvy bez referreru. Google nebo Seznam v referreru samy o sobě nedokládají placenou reklamu.

Matomo získává název kampaně z kampaní označených ve vstupní URL nebo přímo parametrem trackingového požadavku. Aplikační `source` se vytváří až v odkazu do `/rezervace`. Historický report první zaznamenané stránky kampaňové parametry nezachoval, proto z něj nelze určit konkrétní značku, odkaz ani platformu, která štítek `homepage` nastavila. V Matomu zůstává v historickém přehledu mezi neurčenými kampaněmi. [Matomo Tracking API](https://developer.matomo.org/api-reference/tracking-api) · [Implementace klasifikace pro Matomo 5](https://github.com/matomo-org/matomo/blob/5.x-dev/plugins/Referrers/Columns/Base.php)

## Označování reklam a soukromí

- URL pageviewů zachovává atribuční a booking parametry. Parametry, jejichž klíče nebo hodnoty odpovídají známým osobním údajům, se vynechávají; tokenové self-service cesty používají šablonu. Referrer předávaný Matomu obsahuje jen schéma, host a případný port. Cesta, parametry i fragment se zahazují.
- Rezervační odkazy se měří pojmenovanými CTA událostmi. Tokenové stránky odesílají pouze schválené události se šablonou URL.

## Ověření změn

Před nasazením ověř homepage hero, ceník a detail služby. V požadavcích Matomo zkontroluj přesně jednu událost aktivace, reklamní značky a nepřítomnost citlivých dat v `url`, `urlref` a `_ref`. Na desktopu a mobilu projdi opravu neplatného e-mailu, souhrn a úspěšné odeslání. V testech používej izolovanou databázi a testovací režim doručování. Skutečný dopad na dokončené rezervace vyhodnoť z dat po vydání.
