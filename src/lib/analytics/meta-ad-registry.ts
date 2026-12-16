// Approved snapshot of published entities read from PP Studio's Meta account.
// IDs identify advertising objects, not visitors. Labels are curated, never
// copied from an incoming URL or an arbitrary Meta object name.
// Maintain the registry after verifying the parent IDs in Ads Manager.
export type MetaAd = { campaignId: string; campaign: string; adsetId: string; adset: string; adId: string; ad: string };

const acquisition = { campaignId: "120251182870630783", campaign: "Akvizice – rezervace", adsetId: "120251182873260783", adset: "Rezervační sestava Zlín" };
const vouchers = { campaignId: "120251665061950783", campaign: "Vánoční poukazy", adsetId: "120251665076130783", adset: "Voucherová sestava Zlín" };

export const META_AD_REGISTRY: readonly MetaAd[] = [
  { ...acquisition, adId: "120251795785920783", ad: "Skin Balance – MTM" },
  { ...vouchers, adId: "120251795784410783", ad: "Vánoční poukaz – foto MTM" },
  { ...vouchers, adId: "120251868973540783", ad: "Vánoční poukaz – Story MTM" },
  { ...acquisition, adId: "120251795785310783", ad: "Interiér – MTM" },
  { ...acquisition, adId: "120251795787330783", ad: "Reel Ellen – MTM" },
  { ...acquisition, adId: "120251795781920783", ad: "Vánoční studio – Reel Zlín" },
  { ...acquisition, adId: "120251795785570783", ad: "Ošetření – MTM" },
  { ...acquisition, adId: "120251447235840783", ad: "Reel Sara – homepage" },
  { ...acquisition, adId: "120251727052110783", ad: "Prosinec – stírací losy" },
  { ...acquisition, adId: "120251447235940783", ad: "Reel Ellen – homepage" },
  { ...acquisition, adId: "120251183828500783", ad: "Listopad – interiér" },
  { ...acquisition, adId: "120251653650610783", ad: "Reel Ellen – přímá rezervace" },
  { ...acquisition, adId: "120251183825190783", ad: "Listopad – ošetření" },
  { ...acquisition, adId: "120251795657570783", ad: "Vánoční studio – Reel MTM" },
  { ...acquisition, adId: "120251726848610783", ad: "Prosinec – Skin Balance" },
  { ...vouchers, adId: "120251665094270783", ad: "Vánoční poukaz – původní foto" },
];

export const META_MTM_CAMPAIGNS = new Set([
  "ppstudio_meta_skin_balance", "ppstudio_meta_vouchery", "ppstudio_meta_vanocni_studio",
  "ppstudio_meta_interier", "ppstudio_meta_osetreni", "ppstudio_meta_reel_ellen", "spicule_exosome",
]);
