ALTER TABLE "meetings" DROP CONSTRAINT IF EXISTS "meetings_public_comment_source_version_id_fkey";
DROP INDEX IF EXISTS "meetings_public_comment_source_version_id_idx";
ALTER TABLE "meetings"
    DROP COLUMN IF EXISTS "public_comment_source_version_id",
    DROP COLUMN IF EXISTS "public_comment_retrieved_at",
    DROP COLUMN IF EXISTS "public_comment";
