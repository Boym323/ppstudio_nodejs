# Revizní ochrana kolidujících zápisů administrace

## Kontext

Více otevřených administračních formulářů může upravovat stejný záznam. Pozdější odeslání staršího formuláře by jinak přepsalo novější hodnoty a mohlo spustit související audit nebo další vedlejší účinky.

## Rozhodnutí

- Formulář odesílá revizi načteného záznamu. Server porovná revizi a změnu provede podmíněným zápisem v transakci.
- Při neshodě server odmítne celý zápis před auditem a dalšími vedlejšími účinky; formulář zachová rozepsané hodnoty a nabídne načtení aktuálních dat.
- U nastavení se revize vztahuje na kolidující pole daného formuláře, takže nezávislé sekce se navzájem neblokují.
- Veřejnou rezervovatelnost služby ověřují všechny administrační cesty, které ji mohou změnit.
- Historické snapshoty rezervací, ochrana sloučených klientských profilů a neměnnost publikovaných šablon zůstávají zachované.

## Alternativy

- Bezpodmínečné přepsání posledním požadavkem: zamítnuto, protože ztrácí novější změny.
- Zamykání formuláře v prohlížeči: zamítnuto, protože nechrání před jinými relacemi ani procesy.

## Důsledky

Stav konfliktu je součástí výsledku administrační akce. K bezpečnému obnovení slouží nově načtený formulář; opakované odeslání staré revize není dovoleno.

## Stav

schváleno
