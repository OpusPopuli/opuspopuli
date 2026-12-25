# #1630 — Exclude records and resolve the current year in `api` sources

| | |
|---|---|
| Issue | [#1630](https://github.com/OpusPopuli/opuspopuli/issues/1630) |
| Date | 2026-12-25 |
| Author | Rodney Gagnon (with Claude Code) |
| Data classification | Public civic records only (meeting listings). No personal information is read, stored, logged or sent to a model. |
| Branch | `feat/api-source-exclude-year-1630` |

## Why

Santa Cruz County publishes its Board of Supervisors meetings only through
PrimeGov's public JSON API. The `api` source reads it already, and templates
index into lists, so `{documentList.0.templateId}` builds the agenda link: in
all 55 Board meetings for 2025–2026 the first document is the agenda. Two gaps
remain:

1. The upcoming list carries a "Test Board of Supervisors Meeting" on
   2027-12-25, which nothing can drop, so it would be stored as a real meeting.
2. The archive is per year (`?year=`). A hard-coded year goes stale every
   January.

## Design

### `excludeRecords`

`ApiSourceConfig.excludeRecords?: Record<string, string>`: raw response field →
regular expression. A record whose field matches is dropped **before**
`fieldMappings`, so patterns name the API's own fields, the same names the
config author sees in the response. A missing field does not match. Numbers and
booleans are matched as their string form. Objects and arrays never match.

- **Visible:** the run's total is pushed as one warning ("Excluded N record(s)
  matching excludeRecords") and logged as a count. Record content is never
  logged.
- **Loud on misconfiguration:** an invalid pattern fails the source before any
  request is made, rather than matching nothing.
- Pagination still runs on the unfiltered page size, so a page whose records
  are all excluded doesn't end paging early.

### `${year}` / `${previousYear}`

Placeholders in an `api` source's `url` and `queryParams` values, resolved when
each request is made, not when the plugin loads. `${stateCode}` is resolved
once, at plugin load, so a year resolved the same way would go stale on a
service running across New Year.

The year comes from the region's wall clock, not the server's. Containers run
on UTC, which reaches January 1 at 4 PM Pacific on December 31. The source
declares `api.timezone` (IANA), as composite fields already do. A source that
uses a year placeholder without a valid `timezone` fails with an error naming
the missing key, rather than falling back to UTC.

The federal loader's `resolveConfigPlaceholders` leaves unknown placeholders
verbatim, so the two resolvers don't conflict.

## Subtasks

1. **Types** in `packages/common/src/providers/scraping-pipeline/types.ts`: add
   `excludeRecords` and `timezone` to `ApiSourceConfig`, with doc comments.
2. **Handler** in `packages/scraping-pipeline/src/handlers/api-ingest.handler.ts`:
   - compile the patterns once per run;
   - filter raw items in both streaming and accumulation modes;
   - resolve the year placeholders in `buildPageUrl`;
   - put a pure `resolveRequestPlaceholders(value, timezone, now)` in its own
     module, so it can be tested without a clock.
3. **Tests** in `packages/scraping-pipeline/__tests__/`:
   - exclusion in both modes, with its count;
   - a missing field;
   - an invalid pattern;
   - a page entirely excluded, with paging continuing;
   - placeholder resolution either side of New Year in Los Angeles;
   - a missing or invalid timezone.
4. **Docs**: the api-source section of `docs/guides/region-provider.md`.
5. **Follow-on (opuspopuli-regions)**: schema keys plus the Santa Cruz config,
   once this merges and UAT is rebuilt.

No migration. No GraphQL or federation change.

## Risk register

| Risk | Severity × likelihood | Mitigation |
|---|---|---|
| An over-broad pattern silently drops real records | medium × possible | The count is reported on every run. Patterns are anchored by convention (`^Test `), and the Santa Cruz PR shows the stored count against the source. |
| The year flips on server time, not the region's | low × likely without the fix | `api.timezone` is required with a year placeholder. Tests cover 2026-12-31 23:30 Pacific, which is already 2027 in UTC. |
| Existing configs change behaviour | low × rare | Both keys are optional, and an absent key leaves the code path unchanged. The existing handler tests still pass. |
| GPL dependency | — | None added. |
| Personal data exposure | — | Only counts are logged; meeting listings are public records. |

## Effort

About half a day, including tests and docs. The Santa Cruz config follows in a
separate regions PR.
