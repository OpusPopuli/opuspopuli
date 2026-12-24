# Change Record — #1617 Per-county quality scorecard and post-sync checks

> SOC 2 CC8.1 change-management record. Fields marked **PENDING** are closed at
> release time; `/op-validate` collects this record into the release evidence
> pack and must not accept it with pending fields.

| Field | Value |
|---|---|
| **Change ID** | `1617-region-quality-scorecard` |
| **Linked issues** | [#1617](https://github.com/OpusPopuli/opuspopuli/issues/1617); relates to #1601 (county rollout) and #1600 (data sources). PR [#1627](https://github.com/OpusPopuli/opuspopuli/pull/1627), merged 2026-12-23 as `e590c590`. Companion regions PRs: [opuspopuli-regions #130](https://github.com/OpusPopuli/opuspopuli-regions/pull/130) (merged 2026-12-22) and [#133](https://github.com/OpusPopuli/opuspopuli-regions/pull/133) (merged 2026-12-23). Follow-up: [#1628](https://github.com/OpusPopuli/opuspopuli/issues/1628) |
| **Date** | 2026-12-23 |
| **Branch** | `opuspopuli @ feat/1617-region-quality-scorecard`, 30 commits (`4eb3ceae` … `e2bd1944`), 45 files, +5,661 / −108 |
| **Author** | Claude Code (Anthropic Claude), directed by Rodney Gagnon — AI-assisted; each subtask approved by the owner in session before its commit (2026-12-20 to 2026-12-23) |
| **Reviewer(s)** | **None independent.** PR #1627 was merged by the owner on 2026-12-23 (`e590c590`) with no GitHub review recorded. Reviews before merge were AI-run on the owner's behalf (`/op-review`, `/security-review`, the pre-push gate's AI code and security reviews), so they are self-reviews. **Separation of duties is not met** until a second person reviews or countersigns; that must happen before the release approval below |
| **Plan of record** | `docs/plans/1617-region-quality-scorecard.md` (approved 2026-12-20), with every departure recorded in the plan as "As built", "Changes from the approved bar" or "Refined" |

## What changed and why

The county rollout found its defects by accident. Each sync reported success while it:

- stored supervisors with empty contacts (#1605);
- left districts without boundaries (#1607);
- dropped a supervisor (#1611);
- stored a news feed as a bio (#1612);
- stored a submission form as a measure's text (#1615).

This change gives each region a measurable quality bar and makes it the rollout gate.

- **Check registry and thresholds:** one registry of pure checks across representatives, meetings, propositions, boundaries and campaign finance. The thresholds are in one file, each with its reason and the UAT figure it came from. A region's declared gap or unavailable source *explains* a FAIL rather than hiding it (D1, D2, D4).
- **Checks after each sync:** they run as each sync closes. Findings ride on each `pipeline_jobs.result` entry, and a `region_quality_findings` gauge counts them. Checks never block or fail a sync (D5).
- **Admin scorecard:** a GraphQL `regionQualityScorecard` query and a Postman request. `passesGate` is true when no FAIL is left unexplained. A region that can't be scored is listed with an `error` and doesn't pass (D6).
- **D7, no card-only AI bio:** a generated bio that only restates the representative's card is declined and any stored one cleared. The page now links the official source instead.
- **Bio-source audit** (regions #130):
  - bios are now read from official sources where they're published;
  - blocked or absent sources are declared as gaps;
  - nothing works around bot protection.
- **Readable bios:** bios keep the page's paragraphs and lists, and a page's title block and chrome are trimmed.
- **Guide:** "Step 4: Check the Quality Scorecard" in `docs/guides/region-provider.md` makes the scorecard part of every county PR.

## Files (by area)

| Area | Main files |
|---|---|
| Quality checks | `region/src/domains/quality/` (`checks.ts`, `thresholds.ts`, `quality-aggregates.service.ts`, `quality-recorder.service.ts`, `quality-scorecard.service.ts`) |
| Scorecard API | `region-quality.resolver.ts`, `models/region-quality.model.ts`, `region.module.ts`; Postman `Region/Quality Scorecard (Admin)` |
| Sync | `region-worker/src/region-sync.processor.ts`, `representatives-sync.service.ts`, `region-plugin.service.ts`, `bio-generator.service.ts`, `bio-pattern.ts`, `common/metrics/metrics.module.ts` |
| Text extraction | `packages/common/src/utils/html-to-text.ts` (paragraph mode), `packages/scraping-pipeline/src/crawling/detail-crawler.service.ts` |
| Frontend | `app/region/representatives/[id]/page.tsx`, `lib/region/bio.ts`, `components/region/sources/DataSources.tsx`, locales (en, es), GraphQL schema snapshot |
| Docs | `docs/guides/region-provider.md`, the plan |

## Data classification

**Public civic records; no resident personal information.** The repo's compliance profile is
`us-state-privacy` + `soc2`.

- **What the checks read:** officials' public profiles, meetings, measures and boundaries.
- **Identifiers only:** findings, results, logs and the gauge carry record ids, never names, emails or addresses. `log-hygiene.spec.ts` enforces this.
- **No new model input:** D7 only stops storing a generated output.
- **Data scan:** `scripts/data-scan.ts` on the final push passed, with 0 findings (1 existing allowlist entry).

## Risk register

From the plan, updated for what the branch found.

| # | Risk | Severity × likelihood | Mitigation / status |
|---|---|---|---|
| 1 | False positives teach operators to ignore warnings | Medium × Likely | The thresholds were backtested on 10 counties and the state (subtask 6): `meetings.upcoming` was loosened, and undated state initiatives are explained by a declared gap. Every remaining finding is explained |
| 2 | D7 visibly removes bios readers see today | Medium × Likely | Approved 2026-12-20. Only card-restating bios go, and the official link and a gap line replace them. **On deploy, the first representatives sync rechecks every stored AI bio, one LLM call each (UAT held 136 before this branch's syncs)** |
| 3 | The bio audit tempts working around bot protection | High × Possible | #1601 decision held: blocked sources (Contra Costa, Marin, Napa, Mendocino, the Assembly's Republican caucus sites) are declared as gaps; paced requests; the default user agent |
| 4 | Federation composition breaks | Medium × Rare | The change is additive (one query, four types). The gateway composed on UAT and in CI. The frontend schema snapshot was stale at first; CI's E2E check caught it and it was refreshed (`c29bd2cc`) |
| 5 | Names or emails reach logs or findings | Medium × Rare | Record ids only; `log-hygiene.spec.ts` and the data scan both pass |
| 6 | Aggregate queries slow a sync | Low × Possible | Region-scoped queries on existing indexes. The last-meetings lookup was found reading every region's jobs and was scoped to its own (`b85d5944`) |
| 7 | One bad region config stops `region` and `region-worker` starting | High × Possible (found in review) | A quantified space compiled to an invalid regex. Fixed in `9bc2f65c`: patterns now compile correctly, and one that can't compile is skipped with a warning |
| 8 | A bio the model keeps cutting short is regenerated every sync | Low × Possible | It costs LLM calls and never stores a wrong bio. Tracked in #1628 |
| 9 | The gate slows the rollout | Low × Likely | Intended. `WARN` doesn't block, and declared gaps count as explained |
| 10 | Licence conflict (AGPL-3.0) | Low × Rare | No new dependencies |
| — | Migration safety | — | No migration. Findings live in `pipeline_jobs.result` (JSON) |

## Verification evidence

- **Unit tests:**
  - every commit hook ran all workspace suites, and all passed;
  - the region quality, bio-pattern and resolver suites cover each check with a passing and a failing fixture, plus a replay fixture for each defect under "Why";
  - coverage floors are enforced per jest config.
- **Integration tests** on `postgres_test`:
  - region-quality, per-type-sync, generator-provenance and representatives-phase-b pass;
  - a new case holds a legacy card-only bio stale through the real columns;
  - locally, `region.integration` fails for environmental reasons: it reached UAT's gateway on :3000. CI runs it on its own stack and it passed there.
- **CI:**
  - green on the PR at `e2bd1944` (run 51385906136), including both E2E shards;
  - green on `main` after the merge (`e590c590`);
  - one earlier run failed on the stale schema snapshot and was fixed.
- **UAT (subtasks 6 and 7, 2026-12-21 to 2026-12-22):**
  - the backtest across 10 counties and the state is recorded in the plan, subtask 6;
  - after the bio-source audit, a read-only scorecard showed every enabled region passing the gate;
  - after the syncs, the state's 107 bios and Sonoma's 3 open with their text, 108 are in paragraphs and 8 have lists.
- **Behavioural, post-merge on UAT (2026-12-23):** run in place of a separate `/op-verify` step, on UAT running the merged code.
  - **Syncs:** the state representatives sync and the all-counties representatives sync both succeeded with no errors. The state updated 120 legislators, and each of the 10 counties updated 5 supervisors.
  - **Per-sync findings:** every sync recorded its `qualityFindings` on the job, with no FAIL.
  - **D7:** the 24 remaining AI bios were cleared. UAT now holds 130 bios from official pages and 40 with none (database counts; the pages weren't checked in a browser on this run).
  - **Scorecard:** all 12 enabled regions (the state, federal and 10 counties) pass the gate, and no region returned an `error`.
    - **FAILs,** both explained by a declared gap: the state's 48 undated proposed initiatives (`electionDate`) and Lake's district map (`districtBoundaries`).
    - **Unexplained WARNs,** which don't block: Sonoma `bios.real` (3 of 5; Districts 3 and 4 link no biography page), Solano `meetings.agendas` (0.5), San Mateo `propositions.analysis` (2), and `propositions.text-partial` for the state (6), Lake (2) and Sacramento (1).
  - **Found along the way:** the Postman request "Sync — County Reps, All Counties" sent `regionId: "california"`, which names no county, so it synced nothing and reported success. Fixed in the same PR as this record.

## Security evidence

- **Personal-data scan:** passed, 0 findings.
- **`/op-security` (CVEs, filesystem, secrets):** not run as a separate step. The pre-push gate covered the same ground on every push: dependency audit (no HIGH or CRITICAL), Trivy filesystem scan, and gitleaks.
- **`/op-review` (2026-12-22):** two lenses (correctness, performance, types and tests; security, data and federation). No blockers. Six recommended fixes were all made before the PR opened (`9bc2f65c` … `90ce1595`).
- **`/security-review` (2026-12-22):** no findings at confidence 8 or above.
- **Pre-push gate, AI reviews:**
  - Every push passed with no critical or high findings.
  - One push was first blocked by a review timeout, which fails closed, and passed on retry.
  - One medium finding, that an explicit `regionId: null` threw, was fixed in `e2bd1944`.
  - The low findings were either tracked (#1628) or checked and needing no change: the only region pattern with a dot quantifier is lazy, and crossing paragraphs is its intent.
- **Access control:** the scorecard query is `@UseGuards(AuthGuard)` + `@Roles(Role.Admin)`, never public (resolver spec), with a complexity cost of 100 and a bound on the id's length.

## Rollback

- **Backend:** redeploy the previous `v*` tag, or `git revert -m 1 e590c590`.
  - The scorecard query and its types are additive, and the frontend doesn't call them.
  - Findings already written to `pipeline_jobs.result` are extra JSON keys that older code ignores.
  - The `region_quality_findings` gauge simply stops being emitted.
- **Not reversed by a rollback:** AI bios cleared under D7. A rollback doesn't restore them; the next sync under the old code would regenerate card-only bios.
- **Frontend:** redeploy the previous `frontend-v*` tag. The no-bio line and bio formatting revert, and older builds read the same fields.
- **Regions:** pin the previous `@opuspopuli/regions` version (before #130). The bio sources and gaps are config only.
- **No migration,** so nothing needs reversing in the database schema.

## Approval

| | |
|---|---|
| **Record approved by** | Rodney Gagnon, in session, 2026-12-23: approved the record's contents as an accurate account of the change. Not a release approval |
| **Approved for release to production by** | **PENDING.** Needs the independent review above first |
| **Meaning of release approval** | The change was planned, independently reviewed, tested and verified as recorded above, and is reversible as described |
