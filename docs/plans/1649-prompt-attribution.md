# #1649 — Carry prompt attribution to every output: RAG answers, variants, raw versions

| | |
|---|---|
| Issue | [#1649](https://github.com/OpusPopuli/opuspopuli/issues/1649) · part of epic #1637 · related #1281, prompt-service#127 |
| Plan approved | 2027-01-01, by Rodney Gagnon ("just keep going") |
| Author | Rodney Gagnon, with Claude Code |
| Branch | `fix/prompt-attribution-1649` |
| Data classification | None new. Attribution is prompt hashes, version labels, experiment and variant names; a RAG answer's receipt carries no user data |
| Compliance profile | `us-state-privacy`, `soc2` (`.sdlc/compliance-profile.yaml`) |

## Why

Prompt attribution is how an AI output proves which prompt produced it (`CLAUDE.md`, #1143). It is
lost in three places:

1. **RAG answers.** `KnowledgeService.answerQuery` destructures only `promptText`; the answer
   carries no hash or version — the anti-pattern `CLAUDE.md` names.
2. **Remote templates.** `PromptClientService.fetchRemoteTemplate` drops `experimentId` and
   `variantName`, and reduces the service's version string to an integer that every compose
   re-prefixes with `v`.
3. **Variant ids.** The five `variantId` columns (four relevance caches, the briefing cache) are
   never written, so an A/B experiment's outputs cannot be split by variant.

## What we found first

- **Variants are assigned per node, not per user.** prompt-service buckets by API key
  (`experiments.service.ts` `computeBucket(apiKey, experimentId)`), so one client is always served
  the same variant of an experiment. Caching one template per name is therefore correct, and the
  cached entry's `experimentId`/`variantName` is the true attribution of every output composed from
  it.
- **prompt-service always sends `v<integer>`** (`promptVersion: \`v${resolved.version}\``, an Int
  column), so the issue's `2026.12.1` → `v2026` cannot happen today. The raw string is still the
  right thing to carry: it is what the service attests, and it cannot break if the format changes.
- The remote cache is a `MemoryCache`, so adding fields to its entries needs no compatibility path.
- All 17 compose methods attribute the same way (`promptHash: this.hash(template.templateText)`,
  `` promptVersion: `v${template.version}` ``), so one helper replaces them.
- RAG answers are not stored; they return through GraphQL (`QueryResult`). The knowledge subgraph
  already has a receipt type, `RelevanceExplanationProvenance` (#1586).

## Design

### 1. prompt-client (`packages/prompt-client`) and the response type (`packages/common`)

- A served template carries its attribution: the service's `promptVersion` string, `experimentId`
  and `variantName` (null for the local DB copy, whose version is `v<version>`).
- `resolveTemplate` already knows whether the local copy answered while a service is configured;
  that `fallback` flag rides along.
- One `attributionOf(template)` builds `promptHash`, `promptVersion`, `experimentId`,
  `variantName` and `fallback` for every compose.
- `PromptServiceResponse` gains the three as optional fields — additive, so every existing caller
  and mock keeps compiling.

### 2. RAG answers (`apps/backend/src/apps/knowledge`)

- `answerQuery` keeps `promptHash`/`promptVersion` and returns a receipt beside the answer:
  `QueryResult.provenance` (nullable `RelevanceExplanationProvenance`: prompt hash and version,
  model and digest, generated-at). The "no relevant information" reply has no receipt — no model
  wrote it.
- Additive, nullable GraphQL field on the knowledge subgraph; `knowledge-schema.gql` regenerated.
  No gateway code change; composition checked.

### 3. Variant ids on the caches

- The rerank's `provenanceFor` (the one spread into all four relevance-cache writes) and the
  briefing summary's write record `variantId` from the prompt's `variantName`; null when nothing
  was generated, as with the other attribution columns.

### Not in scope

- #1281's structural attribution for the region generators (`LlmGeneratorBase`) — its own issue.
- Exposing the variant on the receipts shown to readers: the columns are for analysis.

## Tests

- prompt-client: a remote template's experiment, variant and raw version reach the response; the
  local copy reports `v<version>` and no variant; `fallback` is true when the local copy answered
  for a configured service.
- knowledge: `answerQuery` returns the receipt (and none for the no-context reply); the rerank
  writes `variantId` on create and update, null on an empty result; the briefing write records it.

## Risk register

| Risk | Severity × likelihood | Mitigation |
|---|---|---|
| Federation: new field on the knowledge subgraph | low × rare | Additive and nullable; schema regenerated; gateway composition checked |
| A caller relied on `promptVersion` being `v<int>` exactly | low × rare | The service only sends that form today; the value is unchanged for it |
| Misattribution if variant assignment ever becomes per-user | medium × rare | Recorded here; the per-name cache would then need a per-user key |
| AGPL / dependency | none | No dependencies added |
| Personal data | none | Attribution fields carry no user data |

No migration: every column written already exists.

## Deploy notes

Release `knowledge`, `region`, `region-worker` and the LLM workers together (they share
prompt-client); the new field is optional, so the frontend needs no change.

## Verification (2027-01-01)

- Unit: prompt-client 137 tests (4 new), knowledge 294 (5 new or extended), full backend 270
  suites / 4826 tests; scraping-pipeline (991) and llm-provider (139), which consume
  prompt-client, pass. Mutations caught: the rerank's variant dropped (2 failures), the briefing's
  (1), the client's raw version and variant dropped (2).
- Schema: `knowledge-schema.gql` regenerated by booting the built knowledge service once (the
  boot then stopped at preflight on a local embeddings-dimension mismatch, after the schema was
  written). The diff is the new nullable field plus the provenance type moving to its first use.
- Federation: knowledge + region compose cleanly with `@apollo/composition` 2.13.3, and the
  supergraph carries `QueryResult.provenance`. Composing all four committed subgraph files fails
  on `User` between users and documents — identically with `main`'s knowledge schema, so it
  predates this change (the committed users `schema.gql` appears stale).
- UAT prompt-service, the built client, read-only: the RAG prompt returned `v1`, no experiment,
  `fallback: false`; a cached second call carried the same attribution; `getServedPromptHash`
  agreed. No experiment runs on UAT, and creating one would be a write to prompt-service's
  database, so the variant path rests on the unit tests.
- Not driven end to end: `answerQuery` through the gateway needs a signed-in session; the
  receipt it returns is covered by the knowledge spec.

## Review follow-ups (2027-01-01)

The code review found no blockers. Fixed here:

- **A cached experiment template could outlive its experiment.** Stale templates revalidate
  against `GET /prompts/:name/hash`, which reports the canonical template without bucketing. A
  control arm whose text matched the canonical one was renewed on every TTL, with its variant,
  after the experiment ended. Templates an experiment served now refetch instead, which
  re-buckets. The reverse — an experiment started while a node holds a warm canonical entry is
  not picked up until the text changes — predates this change. Its outputs are still attributed
  truthfully, to the canonical template.
- **A composed prompt reported only its primary template's fallback.** The structural-analysis,
  PDF rules, detail-plan and document-analysis prompts splice in a second template. `fallback`
  now covers every part. The hash, version and variant still name the primary template, as the
  hash always has.
- **A RAG answer written from the local copy was indistinguishable from a served one.** Its
  receipt names a hash prompt-service may not publish. `answerQuery` now logs a warning
  when the local copy wrote the answer.

Tests: prompt-client 139 (2 new), knowledge 295 (1 new), each caught by removing its fix.

Open: the `variant_id` columns are `VarChar(50)`; prompt-service does not bound variant names.
