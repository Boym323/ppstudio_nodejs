import assert from "node:assert/strict";
import test from "node:test";

import { buildSafeGoogleAdsPath, shouldInitializeGoogleAdsTracking } from "./google-ads";
import { buildSafeMatomoPath } from "./matomo";

const originalEnv = {
  enabled: process.env.NEXT_PUBLIC_GOOGLE_ADS_ENABLED,
  tagId: process.env.NEXT_PUBLIC_GOOGLE_ADS_ID,
};

function setGoogleAdsConfigured() {
  process.env.NEXT_PUBLIC_GOOGLE_ADS_ENABLED = "true";
  process.env.NEXT_PUBLIC_GOOGLE_ADS_ID = "AW-18174837654";
}

function restoreEnv() {
  if (originalEnv.enabled === undefined) {
    delete process.env.NEXT_PUBLIC_GOOGLE_ADS_ENABLED;
  } else {
    process.env.NEXT_PUBLIC_GOOGLE_ADS_ENABLED = originalEnv.enabled;
  }

  if (originalEnv.tagId === undefined) {
    delete process.env.NEXT_PUBLIC_GOOGLE_ADS_ID;
  } else {
    process.env.NEXT_PUBLIC_GOOGLE_ADS_ID = originalEnv.tagId;
  }
}

test("shouldInitializeGoogleAdsTracking respects disabled flag and sensitive routes", () => {
  setGoogleAdsConfigured();

  assert.equal(shouldInitializeGoogleAdsTracking("/", { disabled: false }), true);
  assert.equal(shouldInitializeGoogleAdsTracking("/", { disabled: true }), false);
  assert.equal(shouldInitializeGoogleAdsTracking("/rezervace/storno/token-123"), false);
  assert.equal(shouldInitializeGoogleAdsTracking("/rezervace", {}, new URLSearchParams("voucher=SYNTHETIC-VOUCHER")), false);

  restoreEnv();
});


test("Google Ads page_path nikdy nepřebírá výjimku Matomo pro ID Meta", () => {
  const params = new URLSearchParams({
    mtm_medium: "paid_social", mtm_source: "ig", mtm_campaign: "synthetic_campaign",
    mtm_cid: "120000000000000001", mtm_adset: "120000000000000002",
    mtm_ad: "120000000000000003", service: "skin-balance",
    email: "synthetic@example.test", phone: "777123456", arbitrary: "120000000000000004",
  });
  const expected = "/rezervace?mtm_medium=paid_social&mtm_source=ig&mtm_campaign=synthetic_campaign&service=skin-balance";
  assert.equal(buildSafeGoogleAdsPath("/rezervace", params), expected);
  const matomo = new URL(buildSafeMatomoPath("/rezervace", params), "https://example.test");
  for (const key of ["mtm_cid", "mtm_adset", "mtm_ad"]) {
    assert.equal(matomo.searchParams.get(key), params.get(key));
  }
  for (const key of ["email", "phone", "arbitrary"]) assert.equal(matomo.searchParams.has(key), false);
  assert.equal(params.get("mtm_ad"), "120000000000000003");

  const macros = new URLSearchParams("mtm_medium=paid_social&mtm_cid={{campaign.id}}&mtm_adset={{adset.id}}&mtm_ad={{ad.id}}");
  assert.equal(buildSafeGoogleAdsPath("/", macros), "/?mtm_medium=paid_social");
  assert.equal(buildSafeMatomoPath("/", macros), "/?" + macros.toString());
  assert.equal(buildSafeGoogleAdsPath("/rezervace/storno/synthetic-token", params), "/rezervace/storno/[token]");

  const google = new URLSearchParams("utm_source=google&utm_medium=cpc&gclid=synthetic-click-id&mtm_ad=120000000000000003");
  assert.equal(buildSafeGoogleAdsPath("/", google), "/?utm_source=google&utm_medium=cpc&gclid=synthetic-click-id");
});
