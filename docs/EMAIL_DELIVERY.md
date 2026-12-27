# Provoz e-mailového outboxu

`EmailLog` je zdroj pravdy pro stav zprávy. Worker doručuje pouze `PENDING` záznamy. Idempotency klíč jednoho jobu zůstává `email-log/<EmailLog.id>`.

## Neměnný požadavek a retry

Před prvním voláním transportu worker uloží do `EmailLog.deliverySnapshot` vykreslený předmět, HTML, text, příjemce, odesílatele, reply-to a přílohy ICS/PDF. Další pokusy použijí přesně tento snapshot, i když se mezitím změní šablona, branding, rezervace nebo voucher. Snapshot se při úspěchu nebo terminálním selhání odstraní; po dobu retry proto obsahuje osobní a akční údaje a podléhá stejné databázové ochraně a retenci jako čekající `EmailLog`.

Resend drží idempotency keys 24 hodin. Aplikace automaticky opakuje nejisté požadavky nejvýše 23 hodin od prvního pokusu. Pozdější nejasný ACK přejde do `FAILED` s diagnostikou a bez automatického odeslání. Před ručním opakováním ověřte stav ve výpisu Resend; explicitní resend vytváří nový log a novou identitu požadavku.

SMTP nemá serverovou idempotenci. Prokázané dočasné odmítnutí před přijetím zprávy (například connect refused nebo SMTP 4xx) lze bezpečně opakovat; definitivní SMTP odmítnutí (5xx) přejde do `FAILED`. Pokud po začátku SMTP volání nelze fázi nebo přijetí spolehlivě určit, automatické opakování se zastaví a stav vyžaduje ruční kontrolu. Odložení kvůli cizímu aktivnímu booking lease nezvyšuje retry rozpočet. Log transport žádný e-mail neposílá. Žádný transport zde nezaručuje exactly-once doručení.

Claim se po renderu znovu ověřuje a obnovuje v databázi bez držení transakce přes síť. Zastaralý worker, jehož claim převzala jiná instance, nesmí zahájit provider call. U bookingových zpráv zůstává navíc aktivní booking lease a kontrola komunikační generace.

## Worker, webhooky a health

Worker přepisuje jediný heartbeat `email-delivery` přibližně po 30 sekundách, včetně dlouhého zpracování zprávy. Chráněná diagnostika pro ownera považuje chybějící nebo starší než 90 sekund heartbeat za chybu; veřejné `/api/health` zůstává omezené na dostupnost databáze. Stav fronty uvádí zvlášť splatné zprávy (`due`) a retry s budoucím termínem (`futureRetry`). Budoucí retry samo o sobě není známkou zaseknutého workeru.

Každou minutu worker hledá nejvýše 50 starších než pět minut uložených `UNMATCHED` Resend událostí a zpracuje jedinečné ID zpráv přes existující advisory lock a deduplikační transakci. Neodpovídající událost dostane nový čas kontroly, takže neblokuje další dávku. Tato obnova pouze doplňuje tracking; e-mail neposílá.

Produkční worker zpracovává jednu zprávu na iteraci a plánování připomínek i webhook recovery kontroluje mezi zprávami. Heartbeat tabulka nepředstavuje historii běhů; zůstává v ní jeden aktualizovaný řádek bez neomezeného růstu.

## Migrace a kompatibilita

Migrace `20261215150000_email_delivery_snapshot` přidává tři nullable sloupce bez backfillu a zachovává existující frontu. Migrace `20261215152000_email_worker_recovery` přidává jeden heartbeat záznamový typ a úzký index pro omezenou obnovu webhooků. Nasazení migrací probíhá standardním release postupem; lokální vývoj ani tento dokument migrace nad databází nespouštějí.
