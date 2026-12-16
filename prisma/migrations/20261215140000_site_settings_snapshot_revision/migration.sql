BEGIN;

ALTER TABLE "SiteSettings"
ADD COLUMN "snapshotRevision" INTEGER NOT NULL DEFAULT 1;

CREATE FUNCTION "advance_site_settings_snapshot_revision"() RETURNS trigger AS $$
BEGIN
  IF NEW."snapshotRevision" <= OLD."snapshotRevision" THEN
    NEW."snapshotRevision" := OLD."snapshotRevision" + 1;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "SiteSettings_snapshotRevision_monotonic"
BEFORE UPDATE ON "SiteSettings"
FOR EACH ROW
EXECUTE FUNCTION "advance_site_settings_snapshot_revision"();

COMMIT;
