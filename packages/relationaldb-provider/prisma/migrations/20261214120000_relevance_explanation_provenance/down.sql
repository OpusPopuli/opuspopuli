-- Rollback for #1586. Drops only the two columns this migration added.
ALTER TABLE "bill_relevance_cache"
    DROP COLUMN "prompt_version",
    DROP COLUMN "llm_digest";

ALTER TABLE "proposition_relevance_cache"
    DROP COLUMN "prompt_version",
    DROP COLUMN "llm_digest";

ALTER TABLE "representative_relevance_cache"
    DROP COLUMN "prompt_version",
    DROP COLUMN "llm_digest";

ALTER TABLE "committee_relevance_cache"
    DROP COLUMN "prompt_version",
    DROP COLUMN "llm_digest";
