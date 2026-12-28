import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";

import { initializeVoucherTracking, trackPublicVoucherResult } from "./matomo";

test("Tracking API transport seskupí voucher pageview a události podle jednoho visitor ID", async () => {
  const originalEnv = {
    enabled: process.env.NEXT_PUBLIC_MATOMO_ENABLED,
    url: process.env.NEXT_PUBLIC_MATOMO_URL,
    siteId: process.env.NEXT_PUBLIC_MATOMO_SITE_ID,
  };
  const originalWindow = globalThis.window;
  const hits: URLSearchParams[] = [];
  const requestHeaders: Array<{ cookie?: string; referer?: string }> = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      hits.push(new URLSearchParams(Buffer.concat(chunks).toString("utf8")));
      requestHeaders.push({ cookie: request.headers.cookie, referer: request.headers.referer });
      response.writeHead(204);
      response.end();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  process.env.NEXT_PUBLIC_MATOMO_ENABLED = "true";
  process.env.NEXT_PUBLIC_MATOMO_URL = `http://127.0.0.1:${address.port}/`;
  process.env.NEXT_PUBLIC_MATOMO_SITE_ID = "999";
  (globalThis as typeof globalThis & { window?: Window & typeof globalThis }).window = {
    location: { origin: "https://ppstudio.example.test" },
    document: { cookie: "_pk_id.999.test=abcdef0123456789.1700000000" },
    sessionStorage: { getItem: () => null, setItem: () => undefined },
  } as unknown as Window & typeof globalThis;

  try {
    initializeVoucherTracking("/vouchery/overeni", new URLSearchParams("code=SYNTHETIC-CODE"), false);
    trackPublicVoucherResult(true);
    for (let attempt = 0; hits.length < 4 && attempt < 50; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    assert.equal(hits.length, 4);
    const groupedVisits = new Map<string, URLSearchParams[]>();
    for (const hit of hits) {
      const key = `${hit.get("idsite")}:${hit.get("_id")}`;
      groupedVisits.set(key, [...(groupedVisits.get(key) ?? []), hit]);
    }
    assert.equal(groupedVisits.size, 1);
    assert.deepEqual([...groupedVisits.values()][0]?.map((hit) => hit.get("e_a") ?? "pageview"), [
      "pageview",
      "Otevření přes QR",
      "Ověření zahájeno",
      "Ověření úspěšné",
    ]);
    assert.equal(groupedVisits.keys().next().value, "999:abcdef0123456789");
    assert.ok(hits.every((hit) => hit.get("url") === "https://ppstudio.example.test/vouchery/overeni"));
    assert.ok(hits.every((hit) => !hit.toString().includes("SYNTHETIC-CODE")));
    assert.ok(requestHeaders.every((headers) => !headers.cookie && !headers.referer));
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    for (const [key, value] of Object.entries(originalEnv)) {
      const envKey = key === "enabled" ? "NEXT_PUBLIC_MATOMO_ENABLED" : key === "url" ? "NEXT_PUBLIC_MATOMO_URL" : "NEXT_PUBLIC_MATOMO_SITE_ID";
      if (value === undefined) delete process.env[envKey];
      else process.env[envKey] = value;
    }
    if (originalWindow === undefined) Reflect.deleteProperty(globalThis, "window");
    else (globalThis as typeof globalThis & { window?: Window & typeof globalThis }).window = originalWindow;
  }
});
