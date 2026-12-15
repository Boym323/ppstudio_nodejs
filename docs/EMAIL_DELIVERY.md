# Provoz e-mailového outboxu

`EmailLog` je zdroj pravdy pro stav zprávy. Worker doručuje pouze `PENDING` záznamy. Idempotency klíč jednoho jobu zůstává `email-log/<EmailLog.id>`.

## Neměnný požadavek a retry

Před prvním voláním transportu worker uloží do `EmailLog.deliverySnapshot` vykreslený předmět, HTML, text, příjemce, odesílatele, reply-to a přílohy ICS/PDF. Další pokusy použijí přesně tento snapshot, i když se mezitím změní šablona, branding, rezervace nebo voucher. Snapshot se při úspěchu nebo terminálním selhání odstraní; po dobu retry proto obsahuje osobní a akční údaje a podléhá stejné databázové ochraně a retenci jako čekající `EmailLog`.

Resend drží idempotency keys 24 hodin. Aplikace automaticky opakuje nejisté požadavky nejvýše 23 hodin od prvního pokusu. Pozdější nejasný ACK přejde do `FAILED` s diagnostikou a bez automatického odeslání. Před ručním opakováním ověřte stav ve výpisu Resend; explicitní resend vytváří nový log a novou identitu požadavku.

SMTP nemá serverovou idempotenci. Pokud po začátku SMTP volání není známý výsledek, automatické opakování se zastaví a stav vyžaduje ruční kontrolu. Log transport žádný e-mail neposílá. Žádný transport zde nezaručuje exactly-once doručení.

Claim se po renderu znovu ověřuje a obnovuje v databázi bez držení transakce přes síť. Zastaralý worker, jehož claim převzala jiná instance, nesmí zahájit provider call. U bookingových zpráv zůstává navíc aktivní booking lease a kontrola komunikační generace.

## Migrace a kompatibilita

Migrace `20261215150000_email_delivery_snapshot` přidává tři nullable sloupce bez backfillu a zachovává existující frontu. Nasazení migrace probíhá standardním release postupem; lokální vývoj ani tento dokument migraci nad databází nespouštějí.
