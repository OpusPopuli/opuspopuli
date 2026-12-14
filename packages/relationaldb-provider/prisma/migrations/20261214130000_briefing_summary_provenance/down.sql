-- Rollback for #1452. Drops only the two columns this migration added.
ALTER TABLE "briefing_summary_cache"
    DROP COLUMN "prompt_version",
    DROP COLUMN "llm_digest";
