import "dotenv/config";

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

process.env.NEXT_PUBLIC_APP_NAME ??= "PP Studio";
process.env.NEXT_PUBLIC_APP_URL ??= "https://example.com";
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:5432/ppstudio?schema=public";
process.env.ADMIN_SESSION_SECRET ??= "test-secret-value-with-at-least-32-chars";
process.env.ADMIN_OWNER_EMAIL ??= "owner@example.com";
process.env.EMAIL_DELIVERY_MODE ??= "log";

const dbTest = process.env.RUN_DB_INTEGRATION_TESTS === "1" ? test : test.skip;

dbTest("snapshot nastavení obnoví nejnovější DB revizi i po obrácených a souběžných zápisech", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "ppstudio-settings-snapshot-"));
  const snapshotPath = path.join(directory, "snapshot.json");
  process.env.SITE_SETTINGS_SNAPSHOT_PATH = snapshotPath;

  const [{ prisma }, { ensureSiteSettings, getSiteSettingsReadResult, persistSiteSettingsSnapshot, SITE_SETTINGS_ID }] = await Promise.all([
    import("@/lib/prisma"),
    import("@/lib/site-settings"),
  ]);
  const original = await prisma.siteSettings.findUnique({ where: { id: SITE_SETTINGS_ID } });
  const firstName = "Snapshot first regression";
  const latestName = "Snapshot latest regression";

  try {
    await prisma.siteSettings.update({ where: { id: SITE_SETTINGS_ID }, data: { salonName: firstName } });
    const first = await prisma.siteSettings.findUniqueOrThrow({ where: { id: SITE_SETTINGS_ID } });
    await prisma.siteSettings.update({ where: { id: SITE_SETTINGS_ID }, data: { salonName: latestName } });
    const latest = await prisma.siteSettings.findUniqueOrThrow({ where: { id: SITE_SETTINGS_ID } });

    const outcomes = await Promise.all([
      persistSiteSettingsSnapshot(latest),
      persistSiteSettingsSnapshot(first),
      persistSiteSettingsSnapshot(first),
    ]);
    const file = JSON.parse(await readFile(snapshotPath, "utf8")) as { salonName: string; snapshotRevision: number };
    assert.ok(outcomes.every((outcome) => outcome === "written" || outcome === "current"));
    assert.equal(file.salonName, latestName);
    assert.equal(file.snapshotRevision, latest.snapshotRevision);
    assert.ok(latest.snapshotRevision > first.snapshotRevision);
    assert.equal((await stat(snapshotPath)).mode & 0o777, 0o600);

    const revisionBeforeConcurrentWrites = latest.snapshotRevision;
    await Promise.all([
      prisma.siteSettings.update({ where: { id: SITE_SETTINGS_ID }, data: { phone: "+420 700 000 001" } }),
      prisma.siteSettings.update({ where: { id: SITE_SETTINGS_ID }, data: { contactEmail: "snapshot-test@example.com" } }),
    ]);
    const afterConcurrentWrites = await prisma.siteSettings.findUniqueOrThrow({ where: { id: SITE_SETTINGS_ID } });
    assert.equal(afterConcurrentWrites.snapshotRevision, revisionBeforeConcurrentWrites + 2);
    await Promise.all([persistSiteSettingsSnapshot(first), persistSiteSettingsSnapshot(latest)]);
    assert.equal(JSON.parse(await readFile(snapshotPath, "utf8")).snapshotRevision, afterConcurrentWrites.snapshotRevision);

    await rm(snapshotPath);
    const recovered = await getSiteSettingsReadResult();
    assert.equal(recovered.source, "database");
    assert.equal(JSON.parse(await readFile(snapshotPath, "utf8")).salonName, latestName);

    await rm(snapshotPath);
    await import("node:fs/promises").then(({ mkdir }) => mkdir(snapshotPath));
    assert.equal(await persistSiteSettingsSnapshot(latest), "failed");
    assert.equal((await prisma.siteSettings.findUniqueOrThrow({ where: { id: SITE_SETTINGS_ID } })).salonName, latestName);
    await rm(snapshotPath, { recursive: true, force: true });
  } finally {
    if (original) await prisma.siteSettings.update({ where: { id: SITE_SETTINGS_ID }, data: original });
    else await ensureSiteSettings();
    await rm(directory, { recursive: true, force: true });
  }
});
