-- #1495: how to give public comment at a meeting, as its agenda states it.
-- Additive only: three nullable columns, one index, one foreign key; no
-- backfill. A meeting whose agenda hasn't been read stays NULL, and the page
-- shows no comment line for it (§3): a null is "not in the record".
--
-- Per meeting, not per board: remote-comment details (a webinar link, an ID,
-- a password) change with every meeting, and the full instructions are
-- printed in each agenda, not on the board's site.
ALTER TABLE "meetings"
    -- The agenda's own words: the passage the region config names, its
    -- wrapped lines rejoined and page furniture dropped. Never paraphrased.
    ADD COLUMN "public_comment"                   TEXT,
    -- When the agenda was read.
    ADD COLUMN "public_comment_retrieved_at"      TIMESTAMPTZ,
    -- The archived agenda PDF the passage came from (#1276), so the words
    -- can be checked against the bytes they were read out of.
    ADD COLUMN "public_comment_source_version_id" TEXT;

CREATE INDEX "meetings_public_comment_source_version_id_idx"
    ON "meetings" ("public_comment_source_version_id");

-- SET NULL, never CASCADE: pruning the archive must not take a meeting.
ALTER TABLE "meetings"
    ADD CONSTRAINT "meetings_public_comment_source_version_id_fkey"
    FOREIGN KEY ("public_comment_source_version_id") REFERENCES "source_versions"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
