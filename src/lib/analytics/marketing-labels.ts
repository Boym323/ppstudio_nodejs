// Explicitly maintained public marketing identifiers, not a syntax-based PII filter.
// Add new approved campaign identifiers here; unknown values remain in Matomo only.
const APPROVED_CAMPAIGNS = new Set([
  "ppstudio_meta_skin_balance", "ppstudio_meta_vouchery", "ppstudio_meta_vanocni_studio",
  "ppstudio_meta_interier", "ppstudio_meta_osetreni", "ppstudio_meta_reel_ellen",
  "spicule_exosome", "homepage", "ig", "sadova2",
]);
const HIDDEN = "Ostatní / skryto";
export const safeCampaign = (value: string) => APPROVED_CAMPAIGNS.has(value) ? value : HIDDEN;
const PUBLIC_NETWORK_NAMES = new Set(["facebook", "instagram", "google", "bing", "seznam", "duckduckgo", "yahoo", "youtube", "tiktok", "pinterest", "linkedin", "threads", "x", "twitter", "ecosia", "brave"]);
function safeWebsite(value: string) {
  // Matomo website labels are hosts. Reject paths, credentials, IPs, ports and local names.
  const host = value.trim().toLowerCase().replace(/\.$/, "");
  if (host.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)
    || /(?:^|\.)(?:localhost|local|internal|lan|home|invalid|test)$/.test(host)) return HIDDEN;
  return host;
}
export function sourceName(type: string, value: string) {
  if (type === "campaign") return safeCampaign(value);
  if (type === "website") return safeWebsite(value);
  if (["social", "socialnetwork", "search", "searchengine"].includes(type)) {
    const name = value.trim().toLowerCase();
    return PUBLIC_NETWORK_NAMES.has(name) ? name : HIDDEN;
  }
  return HIDDEN;
}
