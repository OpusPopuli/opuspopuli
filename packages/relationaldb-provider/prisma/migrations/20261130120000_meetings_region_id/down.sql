-- Reverses 20261130120000_meetings_region_id. The backfilled values go with
-- the column; a re-run of the up migration rebuilds them.
DROP INDEX IF EXISTS "meetings_region_id_scheduled_at_idx";
ALTER TABLE "meetings" DROP COLUMN IF EXISTS "region_id";
