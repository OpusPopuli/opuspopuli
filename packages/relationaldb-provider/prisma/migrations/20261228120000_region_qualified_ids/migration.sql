-- Region-qualified meeting, representative and minutes keys (opuspopuli#1641;
-- plan docs/plans/1641-region-qualified-ids.md).
--
-- ── COORDINATED DEPLOY ───────────────────────────────────────────────────
--
-- Ships in the same release as the code that qualifies ids at sync time. The
-- new code against old ids, or old code against new ids, inserts a second row
-- for every representative it cannot match: the #1386 duplicate, each with its
-- own generated biography and claims. So:
--
--   1. Stop region and region-worker, so no old-code sync (the 2 AM cron, a
--      queued job) writes old-form ids after the rewrite.
--   2. Run this migration.
--   3. Start region and region-worker on the new code.
--
-- A failure here (a collision, or rows in region 'unknown') leaves nothing
-- changed, and Prisma records the migration as failed: fix the data, then
-- `prisma migrate resolve --rolled-back 20261228120000_region_qualified_ids`
-- and deploy again.
--
-- ── What changes ─────────────────────────────────────────────────────────
--
-- 1. `minutes.region_id`, backfilled from the region its external id already
--    starts with (minutes ids are minted as `${regionId}-${dataType}-${date}`).
-- 2. Representative and meeting external ids are rewritten to the form the
--    sync now produces: the region in front, unless already there. A
--    representative id in the old core form `ca-{chamber}-{n}` first loses
--    `ca-`, exactly as `canonicalizeRepresentativeId` now reads it.
--
-- Rows with no region_id are left alone: nothing records what to qualify them
-- with, and the sync stamps a region on every row it writes.
--
-- ── Rows in region 'unknown' abort ───────────────────────────────────────
--
-- Before #1641 a sync that could not name its region stamped 'unknown' — the
-- rep-sync script's path did. Qualifying those would give them an `unknown-`
-- id no sync produces, and the next sync would insert each one again. Which
-- region they belong to is not recorded anywhere this can read, so it stops
-- and names them. Set their region_id to the plugin that synced them (the
-- state plugin, for the rep-sync script), then deploy again:
--   SELECT 'representatives', count(*) FROM "representatives" WHERE "region_id" = 'unknown'
--   UNION ALL SELECT 'meetings', count(*) FROM "meetings" WHERE "region_id" = 'unknown';
--
-- ── Collisions abort ─────────────────────────────────────────────────────
--
-- If a rewritten id already belongs to another row, or two rows rewrite to the
-- same id, this raises and changes nothing. Merging two rows is a decision
-- about which representative's history to keep, not something to make here.
-- To check before deploying, run the SELECT in the DO block below as a query.
--
-- ── Why an audit table, and why outside `public` ─────────────────────────
--
-- Once every id carries its region, the database cannot tell an id this
-- rewrote from one a region config had already qualified, so down.sql could
-- not restore the old ids. The rewrites are recorded in
-- `migration_audit.external_id_rewrites_1641`. It sits outside `public`
-- because Prisma manages `public` alone, and `prisma migrate dev` would
-- otherwise propose dropping a table schema.prisma does not model.

-- ── 0. Refuse rows in region 'unknown' ───────────────────────────────────
DO $$
DECLARE
  reps INT;
  mtgs INT;
BEGIN
  SELECT count(*) INTO reps FROM "representatives" WHERE "region_id" = 'unknown';
  SELECT count(*) INTO mtgs FROM "meetings" WHERE "region_id" = 'unknown';
  IF reps + mtgs > 0 THEN
    RAISE EXCEPTION
      'opuspopuli#1641: % representative(s) and % meeting(s) are in region ''unknown''. Nothing was changed; set their region_id to the plugin that synced them first.',
      reps, mtgs;
  END IF;
END $$;

-- ── 1. minutes.region_id ─────────────────────────────────────────────────
ALTER TABLE "minutes" ADD COLUMN "region_id" VARCHAR(100);

UPDATE "minutes" m
SET "region_id" = (
  SELECT rp."name"
  FROM "region_plugins" rp
  WHERE left(m."external_id", length(rp."name") + 1) = rp."name" || '-'
  ORDER BY length(rp."name") DESC
  LIMIT 1
)
WHERE m."region_id" IS NULL;

CREATE INDEX "minutes_region_id_body_date_idx"
  ON "minutes"("region_id", "body", "date");

-- ── 2. The rewrites ──────────────────────────────────────────────────────
CREATE SCHEMA IF NOT EXISTS "migration_audit";

CREATE TABLE "migration_audit"."external_id_rewrites_1641" (
  "table_name" TEXT NOT NULL,
  "row_id"     TEXT NOT NULL,
  "old_id"     TEXT NOT NULL,
  "new_id"     TEXT NOT NULL,
  PRIMARY KEY ("table_name", "row_id")
);

INSERT INTO "migration_audit"."external_id_rewrites_1641"
SELECT 'representatives', r."id", r."external_id", q."new_id"
FROM "representatives" r
CROSS JOIN LATERAL (
  SELECT CASE
    WHEN r."external_id" ~* '^ca-[a-z][a-z0-9]*(-[a-z][a-z0-9]*)*-[0-9]+$'
      THEN lower(substr(r."external_id", 4))
    ELSE r."external_id"
  END AS "core"
) c
CROSS JOIN LATERAL (
  SELECT CASE
    WHEN left(c."core", length(r."region_id") + 1) = r."region_id" || '-'
      THEN c."core"
    ELSE r."region_id" || '-' || c."core"
  END AS "new_id"
) q
WHERE r."region_id" IS NOT NULL
  AND q."new_id" <> r."external_id";

INSERT INTO "migration_audit"."external_id_rewrites_1641"
SELECT 'meetings', m."id", m."external_id", m."region_id" || '-' || m."external_id"
FROM "meetings" m
WHERE m."region_id" IS NOT NULL
  AND left(m."external_id", length(m."region_id") + 1) <> m."region_id" || '-';

DO $$
DECLARE
  clash TEXT;
BEGIN
  SELECT w."table_name" || ': ' || w."old_id" || ' -> ' || w."new_id"
  INTO clash
  FROM "migration_audit"."external_id_rewrites_1641" w
  WHERE EXISTS (
      SELECT 1 FROM "representatives" x
      WHERE w."table_name" = 'representatives'
        AND x."external_id" = w."new_id" AND x."id" <> w."row_id"
    )
    OR EXISTS (
      SELECT 1 FROM "meetings" x
      WHERE w."table_name" = 'meetings'
        AND x."external_id" = w."new_id" AND x."id" <> w."row_id"
    )
    OR EXISTS (
      SELECT 1 FROM "migration_audit"."external_id_rewrites_1641" o
      WHERE o."table_name" = w."table_name"
        AND o."new_id" = w."new_id" AND o."row_id" <> w."row_id"
    )
  LIMIT 1;

  IF clash IS NOT NULL THEN
    RAISE EXCEPTION
      'opuspopuli#1641: a region-qualified id is already taken (%). Nothing was changed; decide which row to keep first.',
      clash;
  END IF;
END $$;

UPDATE "representatives" r
SET "external_id" = w."new_id"
FROM "migration_audit"."external_id_rewrites_1641" w
WHERE w."table_name" = 'representatives' AND w."row_id" = r."id";

UPDATE "meetings" m
SET "external_id" = w."new_id"
FROM "migration_audit"."external_id_rewrites_1641" w
WHERE w."table_name" = 'meetings' AND w."row_id" = m."id";
