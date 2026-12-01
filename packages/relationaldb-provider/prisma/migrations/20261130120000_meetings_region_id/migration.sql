-- Which region each meeting came from (#1482).
--
-- Every county's board is "Board of Supervisors", and meetings had no other
-- jurisdiction key (#1139), so a county page could only take a date-ordered
-- page of all meetings and filter it in the browser. region_id is the region
-- plugin's name, the same key representatives carry, and a county reaches it
-- through region_plugins.fips_code, as countyBoard does (#1481).
--
-- Additive: one nullable column and an index. Public data only.

ALTER TABLE "meetings" ADD COLUMN "region_id" VARCHAR(100);

CREATE INDEX "meetings_region_id_scheduled_at_idx"
  ON "meetings" ("region_id", "scheduled_at");

-- Backfill. Idempotent: both steps touch only rows still NULL.
--
-- 1. Provenance first: the structural manifest or pipeline run that produced
--    the row names its region.
UPDATE "meetings" m
   SET "region_id" = COALESCE(sm."region_id", pe."region_id")
  FROM "meetings" x
  LEFT JOIN "structural_manifests" sm ON sm."id" = x."manifest_id"
  LEFT JOIN "pipeline_executions" pe ON pe."id" = x."pipeline_execution_id"
 WHERE m."id" = x."id"
   AND m."region_id" IS NULL
   AND COALESCE(sm."region_id", pe."region_id") IS NOT NULL;

-- 2. Otherwise the external id, which the region's providers prefix with the
--    plugin name ("california-sonoma-legistar-1531"). The longest matching
--    name wins, so "california-sonoma" is never read as "california". A row
--    that matches no plugin stays NULL: it is shown for no county rather
--    than guessed into one.
UPDATE "meetings" m
   SET "region_id" = p."name"
  FROM (
    SELECT DISTINCT ON (mm."id") mm."id", rp."name"
      FROM "meetings" mm
      JOIN "region_plugins" rp
        ON left(mm."external_id", length(rp."name") + 1) = rp."name" || '-'
     WHERE mm."region_id" IS NULL
     ORDER BY mm."id", length(rp."name") DESC
  ) p
 WHERE m."id" = p."id";
