-- #1452: the briefing's opening paragraph gets the same receipt as the "Why
-- this" explanations (#1586). briefing_summary_cache already records the
-- prompt's hash and the model's name (#1149); this adds the prompt's version
-- and the exact model build, as 20261214120000 did for the relevance caches.
--
-- Additive: nullable, no default. Existing rows keep NULL, which the receipt
-- shows as "Not recorded", and every row expires within 24 hours anyway.
-- Neither column holds personal data: a prompt version label and a model
-- digest.
ALTER TABLE "briefing_summary_cache"
    ADD COLUMN "prompt_version" VARCHAR(20),
    ADD COLUMN "llm_digest"     VARCHAR(80);
