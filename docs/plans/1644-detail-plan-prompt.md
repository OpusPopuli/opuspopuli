# #1644 — The detail crawler's extraction-plan prompt moves to prompt-service

| | |
|---|---|
| Issue | [#1644](https://github.com/OpusPopuli/opuspopuli/issues/1644) · part of epic #1637 · precedent #1414 (`docs/plans/pdf-extract-prompt-to-service.md`) · related #1281, #1642 |
| Plan approved | 2026-12-31, by Rodney Gagnon |
| Author | Rodney Gagnon, with Claude Code |
| Branches | `feat/detail-plan-prompt-1644` (prompt-service) · `fix/detail-plan-prompt-1644` (opuspopuli) |
| Data classification | None new. The prompt carries a public government page's HTML and the source's config; the new columns hold a template hash and version. No CCPA personal information |
| Compliance profile | `us-state-privacy`, `soc2` (`.sdlc/compliance-profile.yaml`) |

## Why

`DetailCrawlerService.deriveExtractionPlan` builds its prompt in code: a fixed instruction block
plus a per-data-type field guide (`getDetailFieldGuide`). That breaks the rule that prompt text
lives only in prompt-service, and it breaks attestation: a plan derived from that prompt is
unversioned and unhashed, and nothing records which prompt produced it. #1414 moved the PDF
prompt and called it "the last inline prompt"; this one was missed.

It still runs. A source reaches it when it declares no `detailFields` and its items carry a
`detailUrl` to an HTML page:

- proposition sources: CA SOS qualified measures, the CA Attorney General, and the Alameda,
  Lake, San Mateo, Santa Cruz, Solano and Sonoma measure sources;
- about 25 county representatives configs not yet rolled out, whose hints map a `detailUrl`.

So it matters for the county rollout, which resumes after epic #1637.

## Design

Mirrors #1414 step for step, plus the step #1414 left undone: persisting the hash.

### 1. prompt-service (`feat/detail-plan-prompt-1644`, from `origin/main`)

- Seed `detail-extraction-plan`, category `structural_analysis`, variables `DATA_TYPE`,
  `CONTENT_GOAL`, `FIELD_GUIDE`, `HTML`. Text copied mechanically from the inline builder.
- Seed `detail-extraction-plan-fields-{representatives,propositions,meetings,default}`, the
  four branches of `getDetailFieldGuide`, verbatim.
- `src/prompts/seed-detail-extraction-plan.spec.ts`: keeps the inline builder VERBATIM as the
  legacy reference, renders the seed with the client's composition rules, and asserts the two are
  byte-identical for each data type (plus an unlisted type, and HTML containing placeholder
  syntax). Verified by mutation: change one byte of the seed, see it fail.

### 2. prompt-client (opuspopuli)

- `getDetailExtractionPlanPrompt({ dataType, contentGoal, html })` → `composeDetailExtractionPlan`:
  main template, fields template for the type falling back to `-default`, one interpolation
  pass. `promptHash`/`promptVersion` are the main template's, as for `pdf-text-rules`.
- Throws when unseeded (#1246): no inline fallback, which would put the text back in this repo.
- `DetailExtractionPlanParams` exported from the package.

### 3. scraping-pipeline (opuspopuli)

- `DetailCrawlerService` injects `PromptClientService` (already provided by the module).
- `deriveExtractionPlan` keeps the HTML simplification and 12 000-char truncation (input
  preparation, not prompt text), fetches the prompt, and sends it with the same options
  (`maxTokens: 512`, `temperature: 0.1`). The inline prompt and `getDetailFieldGuide` are
  deleted.
- An unseeded or unreachable prompt-service fails the derivation, which since #1642 counts as a
  failed plan: nothing stored, up to 3 attempts, then a warning. No silent fallback.
- The "AI derived extraction plan" log line names the prompt: `(detail-extraction-plan v1 <hash12>)`.

### 4. Attestation persisted on the run

- `RawExtractionResult` gains `promptHash?`/`promptVersion?`; `enrichItems` sets them to the
  prompt that produced the plan it used, or, when every derivation failed, the last one sent.
  Absent when the source declared its fields (no prompt was sent).
- `ScrapingPipelineService.mapRaw` carries them onto `ExtractionResult`: one helper, used by the
  main, static-manifest and heal paths, which already paired the raw and mapped results through
  `preserveSourceVersionIds`. **Changed during implementation:** the plan put this in
  `DomainMapperService.map`, but that file's source is hashed into `BULK_MAPPING_VERSION`
  (`bulk-import-key.spec.ts`), so editing it forces a version bump that re-imports every bulk
  campaign-finance row on the next sync. `ExtractionResult.promptHash`'s doc widens from "the pdf
  path" to "a prompt this extraction sent directly, outside its manifest". The link-discovery
  aggregate takes them from its leaves.
- `ExecutionStats` gains the two optional fields; `trackRun` passes them to `finalize`;
  `PrismaExecutionTrackerRepository.finalizeExecution` writes them.
- Migration (additive): nullable `prompt_hash VARCHAR(64)` and `prompt_version VARCHAR(20)` on
  `pipeline_executions`, beside the existing `llm_provider`/`llm_model`. No backfill: older runs
  stay null, which is honest.

That gives propositions, meetings, minutes and bills a full chain: row → `pipeline_execution_id`
→ execution → published prompt. Representatives have no execution link yet; that gap is #1281's
territory and is noted, not widened here. The `pdf` path is not wrapped by `trackRun`, so its
attestation stays on `ExtractionResult` only, as today.

## Deploy order

prompt-service must be seeded before a backend carrying this change runs. Otherwise every
derived detail plan fails (loudly) until it is. The opuspopuli PR says so; the migration is
additive and can apply with the backend deploy.

## Risk register

| Risk | Severity × likelihood | Mitigation |
|---|---|---|
| The moved prompt differs from the inline one, changing derived plans | medium × possible | Byte-equality spec against a frozen copy of the builder, mutation-verified; UAT before/after on a deriving source |
| Backend deployed before prompt-service is seeded | medium × possible | Fails loudly through #1642's failed-plan path (no markup stored); deploy order in the PR and release notes |
| A failed prompt fetch is mistaken for a bad page | low × possible | The failure reason names prompt-service; capped at 3 attempts per run |
| Migration on a busy table | low × rare | Two nullable columns, no default, no backfill: a catalog-only change in Postgres |
| Attestation recorded for the wrong prompt | low × rare | Recorded from the derivation whose plan was used; tests pin declared (absent), derived (present) and all-failed |
| Inline prompt text left anywhere | low × rare | grep for the old text after the change; the gate review checks inline prompts |
| GPL dependency | — | No new dependency |
| Regulated data in prompt or log | — | Public page HTML only; the log line adds a hash and version |

## Tests

- prompt-service: byte-equality spec (5+ cases) and the declared-variables check.
- prompt-client: compose with fields template, fallback to default, placeholder syntax in HTML
  stays literal, throws when unseeded, attests the main template.
- detail-crawler: the prompt client is called with the source's type, goal and simplified HTML;
  the LLM gets its text and the same options; a prompt fetch failure is a failed plan;
  attestation set for a derived plan, absent for a declared one, the last sent when all fail.
- domain mapper / pipeline: attestation carried to `ExtractionResult` and into `finalize`.
- backend: repository writes the two fields; integration test on `postgres_test` that the
  migration applies and the columns round-trip.

## UAT

**Changed during implementation.** No enabled UAT region derives a detail plan: every stored
measure's detail link is a PDF (Alameda 36, Lake 8, San Mateo 29, Santa Cruz 4, Solano 11,
Sonoma 15, California 56 of 57), which the crawler reads as text. Baseline syncs on `main`
(`uat1644-alameda-b0`, `uat1644-ca-b0`) logged no "AI derived extraction plan". After #1643 the
path runs only for the county representatives stubs not yet enabled.

So, as decided 2026-12-31: a one-off script in the region-worker container drives
`DetailCrawlerService.enrichItems` on one real supervisor page from a stub county, with the
worker's own LLM ingestion lane and prompt-service config, first on `main`, then on the branch.
No region config or civic rows change. Execution-row persistence is covered by
`row-producing-run.integration.spec.ts` against `postgres_test`.

1. On `main`: derive a plan for the page; record the plan and what it read.
2. Rebuild UAT prompt-service from the branch (its boot seed writes the five templates), and
   `db-migrate` + region-worker from the branch; run the script again.
3. Expect a comparable plan and bio, the log line naming `detail-extraction-plan v1`, and the
   result's `promptHash` equal to the sha256 of the seeded template.

## Effort

Medium: two PRs, prompt-service first.
