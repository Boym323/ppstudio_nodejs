# PP Studio Media Library

Stručný kontext aktuální implementace Media Library.

## Model

- `MediaAsset` je centrální záznam souboru, metadat a uložených variant.
- `visibility` je `PUBLIC` nebo `PRIVATE` a určuje oblast storage.
- `isPublished` určuje, zda může být asset vydán přes veřejný media access.
- `deletionRequestedAt` je stavová značka mazání; aktivní assety mají hodnotu
  `null`.
- Originál je reprezentovaný poli `storagePath`/`url` a jeho metadata.
- Volitelné varianty jsou `optimized` a `thumbnail`, každá se storage cestou,
  URL, MIME typem, rozměry a velikostí.

## Access

- Veřejný access obsluhují `/media/public/[kind]/[[...path]]` a kompatibilní
  alias `/media/[kind]/[[...path]]`.
- Veřejný handler vydá pouze asset s `PUBLIC`, `isPublished: true` a
  `deletionRequestedAt: null`; stejná podmínka platí pro originál i varianty.
- Veřejné odpovědi médií jsou `private, no-store, max-age=0`, chybové odpovědi
  `no-store`. Již uložené historické kopie nelze tímto zpětně odvolat.
- Next Image optimalizátor má `minimumCacheTTL: 0` a `maximumDiskCacheSize: 0`;
  disková cache optimalizovaných variant je vypnutá, takže každé nové načtení
  ověří publikaci na originu. Reverse proxy musí zachovat originální `no-store`;
  při vypnuté cache stojí každé veřejné načtení jednu kontrolu assetu v databázi.
- Při nasazení této ochrany odstraň dříve uložený obsah pouze z adresáře
  `<release>/.next/cache/images` u releasů, které mohly obsluhovat veřejná média.
  Již stažené kopie v prohlížečích nebo dalších cache tím nelze odvolat.
- Předchozí originální URL mohla být vydaná s roční immutable cache. Již
  uložené kopie mohou zůstat dostupné až do vypršení této původní roční lhůty;
  stažené kopie nelze vzdáleně odvolat. Sdílenou starou cache Next Image lze
  odstranit provozním zásahem, ale audit ani běžný release ji automaticky nemaže.
- Unpublished asset nemá veřejnou URL. Autorizovaný admin jej může previewovat
  přes `/api/admin/media/[area]/[assetId]/preview`.
- Admin preview vyžaduje přístup k media sekci a používá `owner` nebo `salon`.
  Odpověď je privátní a bez uložení do cache.
- Hlavní admin entry pointy jsou `/admin/media` pro OWNER a
  `/admin/provoz/media` pro SALON.

## Library

- `AdminMediaPage` načítá knihovnu server-side přes `listMediaPage`.
- Stránkování probíhá v databázi; výchozí velikost stránky je 48 a řazení je
  `createdAt desc, id asc`.
- Hledání je case-insensitive přes titulek, název souboru, původní název a
  alt text.
- Filtry rozlišují všechna, použitá a nepoužitá média a také kolekci.
- Filtry Studio a Certifikáty otevírají správu celé dané kolekce nezávisle na ostatních filtrech knihovny; grid se v tomto pohledu nezobrazuje duplicitně.
- Usage se zjišťuje hromadně přes `getMediaAssetUsageBatch`.
- `returnTo` zachovává aktuální media route, query kontext a po akci přidává
  flash zprávu; u správy Studio a Certifikátů používá pouze kanonický collection
  kontext. Neplatná hodnota vede na základní route dané oblasti.
- Správa Studio a Certifikátů má vlastní kanonickou URL `collection=<typ>`;
  knihovní parametry `q`, `usage`, `publication` a `page` se z ní odstraňují,
  přičemž `flash` po serverové akci zůstává zachovaný.
- `MediaUploadDialog` je pouze UI formulář nad existující serverovou upload
  pipeline (`uploadMediaAction` → `createMedia` → validace, zpracování a zápis).
- Veřejná media upload pipeline přijímá pouze `PUBLIC` visibility; explicitní
  `PRIVATE` požadavek i náhrada existujícího soukromého média jsou odmítnuty
  před zápisem. Soukromé soubory mají vlastní storage workflow.
- Upload přijímá nejvýše 8 MB a ověřuje skutečné JPEG/PNG/WebP metadata před
  transformací. Povolen je jeden snímek, nejvýše 12 000 px na stranu a 40 MP;
  Sharp má stejný pixelový strop a varianty se vytvářejí postupně. EXIF
  orientace mobilních fotografií se při normalizaci zachovává.
- Jednorázové lokální měření syntetického 12MP JPEG (4 000 × 3 000 px, 70 768
  B) včetně validace a obou variant trvalo 1,7 s; RSS po běhu bylo vyšší asi o
  190 MB. Jde o orientační měření před sjednocením podporovaného runtime, ne
  garantovaný provozní rozpočet.

## Admin picker

- `MediaPicker` nenačítá kandidáty v parent page loaderu. Po otevření dialogu
  volá jednu autorizovanou server action nad společným picker query.
- Query vrací po 24 položkách, řadí `createdAt desc, id asc` a hledá
  case-insensitive přes titulek, uložený i původní název souboru a alt text.
- Kandidáty omezuje sdílený public eligibility filtr a validovaný scope
  `GENERAL`, `COLLECTION`, `REFERENCES` nebo `SERVICE_GALLERY`; exclusions pro
  kolekce, reference a galerii služby odvozuje přímo z databázových relations.
- Každé načtení používá dva konstantní DB dotazy (`count` a stránkovaný
  `findMany`), bez per-asset validace a bez N+1. Uložené singularní vazby v
  Settings se pro prvotní render načtou jedním batch `id IN (...)` dotazem.
- Klient hledání debouncuje, ignoruje zastaralé odpovědi a drží summary právě
  vybraného assetu nezávisle na aktuální stránce výsledků.

## Relations

- `MediaCollection` má právě jeden typ z množiny `STUDIO_GALLERY`,
  `CERTIFICATES` a `REFERENCES`.
- `MediaCollectionItem` drží vazbu assetu, pořadí, viditelnost, alt text a
  caption.
- `ServiceMedia` váže asset ke službě v roli `HERO` nebo `GALLERY`, s pořadím
  a volitelným alt textem.
- `SiteSettings` je singulární záznam s vazbami:
  `contactPhotoMediaId`, `homePortraitMediaId`, `aboutPortraitMediaId` a
  `voucherPdfLogoMediaId`. Poslední vazba je legacy kompatibilita; aktuální
  voucherové PDF ani admin UI ji nepoužívají.

## Rules

- Nová relation použitelná na veřejném webu vyžaduje `PUBLIC`, publikovaný asset
  a `deletionRequestedAt: null`.
- Serverová validace je autoritativní; UI výběr sám o sobě vazbu nepotvrzuje.
- Použité médium nelze smazat. Usage guard zahrnuje SiteSettings, kolekce a
  ServiceMedia; legacy reference voucherového loga se kvůli bezpečnosti mazání
  stále eviduje, i když už není součástí aktuálního renderingu.
- Unpublish použitého média vyžaduje UX confirmation, protože může zmizet z webu.
- Mazání provede DB commit nejdříve a filesystem cleanup až následně.
- Neúspěšný filesystem cleanup po DB smazání nevrací databázovou změnu.
- Náhrada nejprve připraví nové soubory a následně pod řádkovým zámkem přepne pouze cesty a metadata obsahu; publikace, titulek, alt text i identita a vazby assetu zůstanou zachované. Staré varianty uklízí až podle záznamu načteného při přepnutí.

## Audit úložiště

- `scripts/media-audit.ts` kontroluje reference originálů a variant `MediaAsset`
  i privátních master/preview souborů všech `VoucherTemplate`, včetně draftů a
  historických verzí. Obsahové hashe počítá streamem. Chybějící soubory a
  osiřelé kandidáty pouze vypisuje; nic nemaže a kandidát není pokynem k úklidu.
  Kvůli uploadu mezi zápisem souboru a DB commitem audit spouštějte mimo změny
  úložiště a před každým ručním úklidem report znovu ověřte.

## Main files

- Schéma: `prisma/schema.prisma` (`MediaAsset`, kolekce, `ServiceMedia`,
  `SiteSettings`).
- Core library a upload pipeline: `src/features/media/lib/media-library.ts`.
- Repository a usage: `src/features/media/lib/media-asset-repository.ts` a
  `src/features/media/lib/media-asset-usage.ts`.
- Veřejná pravidla a access: `src/features/media/lib/public-media-asset.ts`,
  `src/lib/media/public-media-route.ts`.
- Admin stránka, akce a dialogy: `src/features/admin/components/admin-media-page.tsx`,
  `src/features/admin/actions/media-actions.ts`, `src/features/admin/components/media-asset-detail-dialog.tsx`
  a `src/features/admin/components/media-upload-dialog.tsx`.
