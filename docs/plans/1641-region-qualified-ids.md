# #1641 — Region-qualified meeting, representative and minutes keys

| | |
|---|---|
| Issue | [#1641](https://github.com/OpusPopuli/opuspopuli/issues/1641) · part of epic #1637 · blocks #1640 |
| Plan approved | 2026-12-28, by Rodney Gagnon |
| Author | Rodney Gagnon, with Claude Code |
| Branch | `fix/region-qualified-ids-1641` |
| Data classification | Public civic records only (official names, districts, meeting metadata); no CCPA personal information |
| Compliance profile | `us-state-privacy`, `soc2` (`.sdlc/compliance-profile.yaml`) |

## Why

Meeting and representative external ids are globally unique keys, and the sync upserts on them while
rewriting `regionId`. Where two regions produce the same id, the second sync moves the first region's
row to itself. Minutes have no `region_id`, and a new revision deactivates every region's minutes
with the same body and date.

This also blocks #1640. Running two regions' syncs of one type at once turns these silent overwrites
into unique-key failures, so the per-region lock has to wait for region-qualified keys.

## What the code does today (verified 2026-12-28 against UAT)

- **Most county data is safe by convention, not by design.** The 13 counties' region configs mint
  their ids with the region prefix, e.g. `california-napa-legistar-1000` and
  `california-alameda-supervisor-1`. Core relies on that.
- **Core makes ids region-blind in three places:**
  - `domain-mapper.service.ts` `composeMeetingExternalId` recomposes or synthesises
    `{body}-{title}-{date}`. California's 12 state hearings carry these ids.
  - `domain-mapper.service.ts` `canonicalizeRepresentativeId` rewrites URL-derived ids to a
    hard-coded `ca-{chamber}-{n}`. That is region data in core, and it is the same for every
    county's District 1.
  - `meetings-sync.service.ts` deactivates superseded minutes `where: { body, date, revisionSeq }`.
    Minutes ids already include the region (`minutes-ingest.handler.ts` builds
    `${regionId}-${dataType}-${ymd}`), but the table has no region column.
- **Nothing outside these tables stores the ids.** Foreign keys and the GraphQL lookups
  (`meeting(id)`, `representative(id)`) use UUIDs. Bio currency hashes the prompt input, which does
  not include the external id, so renaming regenerates nothing. District derivation reads trailing
  digits, which a prefix does not change.

## Subtasks

1. **Qualify ids at the write boundary.** Add `qualifyExternalId(regionId, id)` in the backend: return
   `id` if it already starts with `${regionId}-`, otherwise `${regionId}-${id}`. Apply it at the start
   of the meetings and representatives syncs, before anything matches on ids (the bio copy-back
   matches scraped reps by external id). The mapper does not know the region; the sync services do,
   and already stamp `regionId` on every row.
2. **Drop the hard-coded `ca-` in the mapper.** URL-derived representative ids become
   `{chamber}-{n}`, which the sync qualifies to `california-assembly-22`. Remove the
   `ca-(assembly|senate)` special case. The mapper stays idempotent on its own output.
3. **Migration**, additive, with `migration.sql` and `down.sql`:
   - Add a nullable `minutes.region_id` and an index. Backfill it from the longest
     `region_plugins.name` that prefixes `external_id`.
   - Rewrite existing ids to the form the new code produces, so the next sync updates the same rows
     instead of inserting duplicates (the #1386 failure mode):
     - Representatives: strip a leading `ca-` from `ca-{chamber}-{n}`, then prefix the region.
     - Meetings: prefix the region where it is missing.
   - Abort on any collision rather than merge. `down.sql` reverses the rewrite and drops the column.
   - Abort on rows in region `'unknown'` (written by the rep-sync script's path before this fix):
     qualified, they would get an `unknown-` id no sync produces. The database does not record
     which plugin wrote them, so the operator sets their region first (review, 2026-12-29).
   - Deploy order: stop region and region-worker, migrate, start them on the new code, so no
     old-code sync writes old-form ids after the rewrite.
4. **Minutes:** stamp `regionId` on write, and add it to the revision-deactivation filter.
4a. **Every path names its region, or the sync refuses** (found on UAT, 2026-12-29).
   `syncDataType`, the path `scripts/run-rep-sync.ts` takes, passed no region, so the sync
   fell back to `'unknown'` and left ids unqualified. Against migrated rows that inserted
   120 duplicate state legislators. `syncDataTypeFrom` now passes `regionId ?? pluginName`
   to both syncs, `syncDataType` throws when no plugin is active (it used to invent `'local'`),
   and both syncs throw rather than write when they still cannot name a region.
5. **Tests:**
   - Unit: two counties producing colliding raw ids keep separate rows; minutes deactivation stays
     inside one region; `qualifyExternalId` is idempotent; mapper output loses `ca-`.
   - Integration (real `postgres_test`): the migration's rewrite produces exactly the ids the new
     sync code produces for the same rows.

## Expected effect on UAT data (dry run, 2026-12-28)

| Table | Rows rewritten | Example | Collisions |
|---|---|---|---|
| representatives | 125 (120 state, 5 Sonoma) | `ca-assembly-1` → `california-assembly-1`; `sonoma-district-1` → `california-sonoma-sonoma-district-1` | 0 |
| meetings | 12 (California state hearings) | `assembly-health-…` → `california-assembly-health-…` | 0 |
| minutes | 67 backfilled with `region_id = california` | — | — |

## Not changed (recorded in the PR)

- **14 meetings with no `region_id`.** Left from before July; nothing records their region, so they
  cannot be qualified. They are unaffected.
- **Legislative committees** are keyed `chamber:name` with no region. Only state committees exist
  (109 rows, Assembly and Senate) and no county produces committees. Separate issue.
- **Sonoma's representative ids** become `california-sonoma-sonoma-district-1`: unique, but awkward.
  Making Sonoma's config mint `california-sonoma-supervisor-N` like the other counties would be an
  opuspopuli-regions change plus a second rename.

## Risk register

| Risk | Severity × likelihood | Mitigation |
|---|---|---|
| The migration misses a rename, so the next sync inserts duplicate reps and bios | high × possible | The rewrite targets exactly the form the new code produces; an integration test asserts it |
| Production holds reps or meetings in region `'unknown'` | high × possible | The migration aborts and names them; set their region_id, `migrate resolve --rolled-back`, deploy again. Check with the query in the migration header before deploying |
| Production holds ids UAT does not | medium × possible | Collision-checked SQL that aborts rather than merges; run the dry-run query on production before deploy |
| A sync path that names no region writes unqualified ids beside the migrated rows | high × likely (it happened on UAT) | Region passed on every path; a sync that cannot name one throws before fetching; unit tests cover the `syncDataType` path against qualified stored ids |
| A scraper emits the legacy `ca-assembly-22` form directly | medium × rare | Raw ids come from profile URLs; a unit test pins the old form's handling |
| Migration and code deploy are coupled | medium × likely | One release; the migration runs before region and region-worker restart, the normal order |
| GPL or licence exposure | low × rare | No new dependencies |

## Effort

M: about one focused session plus review.
