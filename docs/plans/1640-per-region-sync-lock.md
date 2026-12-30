# #1640 — Per-region sync lock

| | |
|---|---|
| Issue | [#1640](https://github.com/OpusPopuli/opuspopuli/issues/1640) · part of epic #1637 · unblocked by #1641 (PR #1676) |
| Plan approved | 2026-12-29, by Rodney Gagnon |
| Author | Rodney Gagnon, with Claude Code |
| Branch | `fix/per-region-sync-lock-1640` |
| Data classification | None. Lock keys, cron patterns and child-job ids only; no CCPA personal information |
| Compliance profile | `us-state-privacy`, `soc2` (`.sdlc/compliance-profile.yaml`) |

## Why

The region-sync lock is keyed by data type alone, and `staggeredCron` varies only the minute. Every
county's meetings (or representatives, or propositions) sync contends for one lock in the same hour,
so the counties run one after another and each waiting job is re-delayed every minute. At 58
counties a slow county site delays every other county's data.

## What the audit found (2026-12-28)

The issue proposed keying the lock by region and type. An audit of each type's writes found that
unsafe as written:

- **campaign_finance is unsafe per region.** No finance table has a region column, and every
  post-sync step (amendment supersession, cover-page, IE, proposition-finance and
  candidate-committee linkers, filing reconciliation) runs over the whole corpus. Federal and
  california both sync it. Two at once can deadlock, silently skipping steps.
- **Representative and meeting ids collided across regions.** Fixed first, in #1641.
- **A job with no `regionId` syncs every region of its type**, so a per-region key alone would let it
  run beside a scoped job.
- **Shared output-lane jobs couple two regions' syncs.** Propositions analysis is corpus-wide on
  purpose (`PropositionAnalysisService.generateMissing`: a prompt revision must reach every region,
  and some regions sync propositions monthly or yearly). So two regions' syncs queue the same
  deterministic job ids and wait on them. When one is cancelled, or its lane aborts or times out,
  `dropWaiting` removes those jobs, and the other sync counts them as failed ("removed from the
  queue"). The committee description and activity lanes select by chamber, which every county
  shares ("Board of Supervisors"); harmless today (no county has committees), not once one does.

## Design

### 1. Lock (`region-worker/src/data-type-lock.ts`)

- **Per-region types:** meetings, propositions, representatives. Their rows are region-scoped
  (#1641), so two regions of one type may run at once; one region and type still excludes itself.
- **Every other type keeps the type-wide key**, unchanged in name, so old and new workers exclude
  each other across a deploy.
- **Keys**, per per-region type:
  - `<prefix>:locks:region-sync:<type>` — the type-wide key (as today);
  - `<prefix>:locks:region-sync:<type>:region:<region>` — one region's lock;
  - `<prefix>:locks:region-sync:<type>:regions` — a sorted set of the regions holding a lock,
    scored by expiry, so a crashed holder drops out at its expiry.
- **A region job** takes its region key only while the type-wide key is free.
- **A job with no region** takes the type-wide key only once no region holds a lock. If some do, it
  *reserves* the type-wide key (short TTL, token = its job id), so new region jobs cannot start and
  starve it; its retry after the lock delay finds its own reservation and proceeds once the set
  drains.
- Each acquire, renew and release is one Lua script on Redis's own clock (`TIME`). Assumes a single
  Redis node (true of every node today); Redis Cluster would need the keys hash-tagged.

### 2. Shared child jobs (`common/child-jobs/child-job-batch.ts`)

A batch records each job BullMQ reports as `duplicated` — an add that collapsed onto a job already
in flight, ours or another sync's — as shared. On a cancel, abort or idle timeout, a shared job that
has not started is left queued: the batch stops waiting for it rather than removing it, so whoever
else waits still gets its outcome. Jobs only this batch waits on are removed as before.

### 3. Cron stagger (`region-worker/src/cadence.utils.ts`)

The hour as well as the minute gets a stable per-source offset, within
`REGION_SYNC_CRON_WINDOW_HOURS` (default 4: a 2 AM cadence spreads over 02:00–05:59). The window is
cut at midnight so a day-pinned cadence keeps its day; a non-numeric hour field is left alone. The
hash moves from a character-code sum to FNV-1a, so the minute and hour offsets are independent. The
#1639 reconcile moves existing schedulers to their new times on the first boot.

## Out of scope

- Region-qualifying `LegislativeCommittee` (keyed `chamber:name`), noted in #1676.
- Making campaign_finance region-safe (a region or source-system column on the finance tables).
- #1674 (shared-scheduler cadence depends on source order).

## Tests

- Unit: lock key choice and scripts' call shape; batch handling of shared jobs on cancel, abort and
  timeout; cron stagger (window, midnight cut, non-numeric hour, determinism).
- Integration (real Redis, `per-type-sync-jobs.integration.spec.ts`): two regions held at once; the
  same region refused; an unscoped job waits for region holders, reserves, then blocks new regions;
  a crashed holder's set entry expires; release never deletes another holder's lock.
- UAT: two counties' meeting syncs overlap; cancelling one region's propositions sync leaves the
  other's analysis jobs counted, not failed.

## Risk register

| Risk | Severity × likelihood | Mitigation |
|---|---|---|
| An unscoped job starves behind a stream of region jobs | medium × possible | Its reservation blocks new region jobs while it waits |
| An unscoped job's reservation lapses while it waits for a worker slot | low × possible | Reserved for 3× the retry delay and re-reserved on every attempt; with both slots on long syncs it can lapse and region jobs slip in — delay, not deadlock |
| A stalled attempt renews or releases the lock its requeued retry took | high × rare | Every attempt holds the lock with its own token; the job id names only the reservation (review finding, regression test) |
| A cancel lands before the `duplicated` event, or every sharer cancels | low × rare | The first removes a shared job and the other sync counts it failed; the second leaves it to run unwatched. Running shared jobs are waited out |
| A crashed worker leaves a region entry behind | medium × rare | Entries are scored by expiry and purged; renewal moves the expiry |
| A deploy moves every cron time at once | low × likely | One-time; the #1639 reconcile upserts the new patterns and removes none |
| More counties at once means more LLM load | medium × possible | The GPU lane already serialises model calls; `BULLMQ_QUEUE_REGION_SYNC_CONCURRENCY` still caps syncs per worker |
| An old worker overlaps a new one during deploy | low × rare | Deploys stop then start the single worker; the type-wide key name is unchanged |
| Redis Cluster rejects multi-key scripts | low × rare | Single-node Redis everywhere; noted in code |
| AGPL / dependency | none | No new dependencies |
