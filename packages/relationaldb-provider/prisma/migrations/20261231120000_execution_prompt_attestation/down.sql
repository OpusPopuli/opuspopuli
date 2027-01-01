-- Rollback for #1644. Drops only the two columns this migration added.
ALTER TABLE "pipeline_executions"
    DROP COLUMN "prompt_hash",
    DROP COLUMN "prompt_version";
