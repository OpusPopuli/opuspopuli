-- Rollback for 20261228120000_region_qualified_ids (opuspopuli#1641).
--
-- Restores every external id the migration rewrote, from the record it kept,
-- and drops what it added. Roll the code back in the same step: the old code
-- against new ids, like the new code against old ones, inserts a second row
-- for every representative it cannot match (#1386).
--
-- A row the new code created after the migration has no record here and keeps
-- its region-qualified id. Old code will not match it; find such rows with
--   SELECT external_id FROM "representatives" r
--   WHERE NOT EXISTS (SELECT 1 FROM "migration_audit"."external_id_rewrites_1641" w
--                     WHERE w."row_id" = r."id")
--     AND r."external_id" LIKE r."region_id" || '-%';
-- before running this, since the record is dropped below.
--
-- Run it as one transaction, so a failure part-way cannot leave ids half
-- restored:  psql -1 -v ON_ERROR_STOP=1 -f down.sql

UPDATE "representatives" r
SET "external_id" = w."old_id"
FROM "migration_audit"."external_id_rewrites_1641" w
WHERE w."table_name" = 'representatives' AND w."row_id" = r."id";

UPDATE "meetings" m
SET "external_id" = w."old_id"
FROM "migration_audit"."external_id_rewrites_1641" w
WHERE w."table_name" = 'meetings' AND w."row_id" = m."id";

DROP TABLE "migration_audit"."external_id_rewrites_1641";
DROP SCHEMA IF EXISTS "migration_audit" RESTRICT;

DROP INDEX IF EXISTS "minutes_region_id_body_date_idx";
ALTER TABLE "minutes" DROP COLUMN "region_id";
