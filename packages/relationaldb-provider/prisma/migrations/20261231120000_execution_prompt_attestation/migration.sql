-- #1644: a pipeline run records the prompt it sent directly, outside its
-- manifest: the detail crawler's extraction-plan prompt, for a source that
-- declares no detailFields. Propositions, meetings, minutes and bills already
-- point at their run (pipeline_execution_id), so this completes the chain
-- from a row to the published prompt behind it. The structural-analysis
-- prompt's hash stays on structural_manifests.
--
-- Additive: nullable, no default, no backfill. Older runs keep NULL, which is
-- honest: nothing recorded which prompt they used. Neither column holds
-- personal data: a sha256 hex digest and a version label.
ALTER TABLE "pipeline_executions"
    ADD COLUMN "prompt_hash"    VARCHAR(64),
    ADD COLUMN "prompt_version" VARCHAR(20);
