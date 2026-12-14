-- #1586: a "Why this" explanation gets the same receipt as every other
-- AI-written passage. The four relevance caches already record the prompt's
-- hash and the model's name (#1149); this adds the prompt's version and the
-- exact model build, so the receipt can name both.
--
-- Additive: nullable, no default. Existing rows keep NULL, which the receipt
-- shows as "Not recorded" — true of them. Neither column holds personal data:
-- a prompt version label and a model digest.
ALTER TABLE "bill_relevance_cache"
    ADD COLUMN "prompt_version" VARCHAR(20),
    ADD COLUMN "llm_digest"     VARCHAR(80);

ALTER TABLE "proposition_relevance_cache"
    ADD COLUMN "prompt_version" VARCHAR(20),
    ADD COLUMN "llm_digest"     VARCHAR(80);

ALTER TABLE "representative_relevance_cache"
    ADD COLUMN "prompt_version" VARCHAR(20),
    ADD COLUMN "llm_digest"     VARCHAR(80);

ALTER TABLE "committee_relevance_cache"
    ADD COLUMN "prompt_version" VARCHAR(20),
    ADD COLUMN "llm_digest"     VARCHAR(80);
