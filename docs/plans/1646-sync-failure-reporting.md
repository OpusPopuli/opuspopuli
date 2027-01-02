# #1646 — Report sync failures as failures, against the right data type

| | |
|---|---|
| Issue | [#1646](https://github.com/OpusPopuli/opuspopuli/issues/1646) · part of epic #1637 · same family as #1595, #1603, #1604 |
| Plan approved | 2027-01-01, by Rodney Gagnon |
| Author | Rodney Gagnon, with Claude Code |
| Branch | `fix/sync-failure-reporting-1646` |
| Data classification | None. Results carry data-type names, counts and service names; no CCPA personal information |
| Compliance profile | `us-state-privacy`, `soc2` (`.sdlc/compliance-profile.yaml`) |

## Why

Two paths in `region-sync.service.ts` make a sync that failed, or did nothing, look wrong or look
successful:

1. **A county plugin that fails to build is reported as REPRESENTATIVES**, whatever was requested.
   A county with a broken stored config, synced for MEETINGS, shows a REPRESENTATIVES failure and no
   MEETINGS row, so an operator checking meetings sees nothing wrong.
2. **A missing sync service returns an empty success.** The issue names meetings, county thresholds
   and county statistics; the same `return { processed: 0 }` is in propositions, representatives,
   campaign finance, civics, the election calendar, and the bills path without a prompt client or
   LLM. A DI regression that dropped one of them would turn every sync of that type into
   "0 processed, 0 errors" in production with nothing alerting.

## What we found first

- Every one of these services is provided by `RegionDomainModule`, which both the region service
  and region-worker load. Production never lacks one; the change only makes a future wiring
  mistake visible.
- `runPluginSync` already catches a throw per data type and records an error result for it, so a
  handler that throws needs nothing else.
- `DeclarativeRegionPlugin.getSupportedDataTypes()` counts a type only if it has a source not
  marked `unavailable`; types with only unavailable sources get a `skipped` result (#1600).
- `syncDataType` (the rep-sync script's path) syncs through `RegionProviderService`, which has no
  `getDataSources`; it is only ever called for REPRESENTATIVES, which doesn't use it.

## Design

### 1. Build failures, per data type

`syncCountyPlugins`' catch records one failure per type the county would have synced:

- the types its stored config can read (a source not marked `unavailable`) — the rule the plugin
  itself uses — limited to the types requested;
- when every source it names is declared unavailable, the types it names, so the build failure
  still shows rather than passing as a skip;
- when its config names no synced type at all (unreadable), every synced type requested — a
  failure must always leave a visible result;
- a requested type the county doesn't declare gets no result, as a successful run would give.

"Synced type" means one of `SYNCED_DATA_TYPES`: the types with a sync handler. BOUNDARIES and
LOBBYING have none, so a failure is never filed under them. `syncDataTypeFrom`'s handler map is
typed `Record<SyncedDataType, SyncHandler>`, so the compiler rejects a list and a map that
disagree (checked: adding LOBBYING to the list fails tsc with TS2741).

### 2. A missing service is an error

Each sync handler whose service (or prompt client / LLM, or the plugin's `getDataSources`) is
absent throws `"<Type> sync is not wired: <Service> is not provided"`. A region that declares no
sources of a type keeps its zero result and its "No … sources configured" log.

Unchanged: the admin helpers `regenerate*` / `backfill*`, which return 0 — they are not syncs.

### 3. Tests

- Unit: a build failure reports every requested type the county declares, not REPRESENTATIVES;
  declared-unavailable types are left out; an unreadable config reports the requested types.
- Unit: each missing service yields an error result for its type, naming the service.
- Hand-built specs that relied on the silent zero get the service stubbed.
- UAT: rebuild region-worker once its queue is idle; sync a county and check the results.

## Risk register

| Risk | Severity × likelihood | Mitigation |
|---|---|---|
| A deployment that genuinely lacks a service now reports errors | low × rare | Every service is in `RegionDomainModule`; both entry points load it |
| Hand-built specs relied on the silent zero | low × likely | Stub the service; the suite finds them |
| Too many failure rows for one broken county | low × possible | Limited to the types requested and declared |
| AGPL / dependency | none | No dependencies added |
| Personal data | none | Only type names, counts and service names reach results and logs |

No migration, no GraphQL change, no federation impact.

## Deploy notes

None beyond the usual release of region and region-worker.

## Verification (2027-01-01)

- Unit: 270 suites / 4811 tests pass, including the new specs. Mutations caught: filing build
  failures under REPRESENTATIVES again (2 failures); restoring the silent zero for meetings and
  county statistics (2 failures).
- Integration: the four suites that build `RegionSyncService` by hand pass (48 tests).
- UAT, region and region-worker rebuilt from the branch (queue idle first): clean boot, 60 configs
  synced. A `california` sync of `county_thresholds` updated 58 rows with no errors.
  `county_statistics` reached `CountyStatisticsSyncService` and failed there on UAT's missing
  `CENSUS_API_KEY`, as it did before this change. UAT wires every service, so no
  "not wired" error can occur there; the broken-county path is covered by unit tests rather than
  by editing a stored config in the shared database.

## Review follow-ups (2027-01-01)

Self-review (sole committer; needs countersignature). No blockers. Applied:

- The fallback uses the synced types, not every `DataType` (no BOUNDARIES or LOBBYING rows).
- A county whose sources are all unavailable is filed under the types it names, not every type.
- `failedResult` builds the failure row for both the build-failure and per-type catch paths
  (one shape, and a thrown non-Error keeps its text).
- `syncDataType` documents that its shared provider lists no sources.
- Tests added: the LLM-absent bills branch; a plugin without `getDataSources` for thresholds,
  statistics and bills; the export path still importing without a prompt client or LLM; an
  unscoped build failure; the new helper rules. Unit suite: 4821 tests pass.

Security review: no findings.
