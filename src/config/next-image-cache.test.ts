import assert from "node:assert/strict";
import test from "node:test";

import nextConfig from "../../next.config";

test("odvolatelná veřejná média vypínají persistentní cache optimalizátoru Next Image", () => {
  assert.equal(nextConfig.images?.minimumCacheTTL, 0);
  assert.equal(nextConfig.images?.maximumDiskCacheSize, 0);
});
