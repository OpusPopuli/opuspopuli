# #1600 — Where each county's data comes from, and what we can't read

Status: steps 1–2 merged (opuspopuli #1620, regions #126). This plan covers step 3.

## Already done

- `DataSourceConfig.unavailable { reason, checkedOn }` and `gaps [{ field, reason, checkedOn }]`,
  reasons from `SOURCE_UNAVAILABLE_REASONS`. Every sync path and the scheduler skip a declared source.
- The nine rolled-out counties declare 13 unavailable sources and 5 gaps.

## What the data already holds

- **Per-source reads:** `pipeline_executions` has one row per source read: `region_id`, `source_url`,
  `data_type`, `success`, `executed_at`, indexed on `(region_id, data_type, executed_at)`.
  - API and bulk sources append a label after `#` (`…/events#Board of Supervisors`,
    `dbwebexport.zip#RCPT_CD.TSV#…`). A row matches its config source on the URL before the first `#`.
  - This is a better record than `pipeline_jobs`, which is per data type, can say "succeeded" with a
    failed type inside `result[]`, and has no region on county fan-out parents.
- **Reads outside the pipeline:** the state's figures (`county_statistics.retrieved_at`), thresholds
  (`county_thresholds.retrieved_at`, by `source_url` and `population_source`) and civics pages
  (`civics_page_extractions.checked_at`) record their own reads with no region; they are the state's.
- **Raw error text** (`pipeline_executions.error_message`, `pipeline_jobs.error_message`) is never
  read by this feature.

## Decisions

| # | Decision | Why |
|---|---|---|
| D1 | Per-source status comes from `pipeline_executions`, mapped server-side to the fixed vocabulary: `read` (read successfully) · `stale` (not checked recently) · `unavailable` (not yet available) · `not-configured` | Issue wording rules; no raw error reaches a page |
| D2 | "Read recently" = read successfully within twice the source's scheduled interval, never less than 7 days: a week for the daily county sources, two months for monthly figures, two years for yearly ones. Status is `READ` or `NOT_READ_RECENTLY`; the page also shows when we last *checked*, so a recent failed check after an older success reads as both dates | "Last checked", never "out of date"; a fixed week would call the yearly figures stale |
| D3 | `not-configured` rows: the county data types the platform shows (`meetings`, `representatives`, `propositions`, `campaign_finance`) that an enabled county has no source for. A platform list, not region data | A county without a measures source must not look like a county with no measures |
| D4 | (Approved 2026-12-20) Publisher name and reader link: an optional `publisher: { name, url }` on a source in `@opuspopuli/regions`, falling back to the source URL's host and its origin + path (the existing `publicLink`: no query, fragment or user info) | API URLs (Legistar, ArcGIS) are not pages a reader can open; a host name is not a publisher |
| D5 | One public query, `regionDataSources(regionId)`, plus `dataSourcesIndex` for the statewide view (enabled regions only). Federation checked at the gateway | Issue implementation notes |
| D6 | A manual sync of a declared type records a skipped entry in the job result (`skipped: "unavailable"`, with the reason code) and logs it, instead of an empty "succeeded" | Review suggestion on #1620 |

## Subtasks

1. **Skipped syncs say why** (D6), and the plugin health line counts readable and declared sources apart.
2. **`publisher` in the regions schema** (D4): schema, types, tests; fill it for the nine rolled-out county configs.
   The state's 39 sources fall back to host until filled (follow-up).
3. **Backend query** (D1–D3, D5): `RegionDataSourceModel` rows (dataType, publisherName, publisherUrl,
   method, lastCheckedAt, lastReadAt, status, reason, gaps), resolver, service over config +
   `pipeline_executions`. Unit tests for the status mapping, plus an integration test on
   `postgres_test`. A test asserts that no row field can carry `error_message`.
4. **Sources pages:** `/region/county/[fips]/sources` and a statewide index (`/region/sources`),
   linked from the county page, How it works and /transparency. en/es; `pnpm test:a11y`.
5. **County view:** a source line under each section, and what we can't read, per the approved
   design (below). en/es; a11y.
6. **Verify on UAT** (`/op-verify`): an enabled county with each status; Spanish; phone width.

## County view design: approved by the owner 2026-12-20

The county view hides a section that has no sourced data (§3, R4). #1600 says an unavailable type
must say so, not look empty. Campaign finance has no county section at all. Proposed:

- A **source line** under each rendered section: "Source: Napa County Legistar · read Dec 20, 2026".
- A **"Where this comes from"** section at the foot of every enabled county's page, one line per data
  type. A type we can read shows its source line. A type we can't shows what is missing, where we
  tried (linked) and what's in the way, plus any gaps. It ends with a link to the full sources page.

## Risk register

| Risk | Severity | Likelihood | Mitigation |
|---|---|---|---|
| Upstream error text reaches a page | High | Low | Status mapped server-side; models have no free-text field; test asserts the vocabulary |
| A source URL carrying a credential is published | High | Low | Publish the `publisher.url` or `publicLink` form only (no query, fragment or user info) |
| "Read successfully" read as "data correct" | Medium | Medium | Wording per #1600; the site-wide reading notice covers accuracy |
| Execution rows don't match a config source (URL changed) | Low | Medium | Unmatched source shows "not checked recently", not an error; matched on URL before `#` |
| Query cost on the statewide index | Low | Low | One grouped query over the indexed columns for enabled regions |

## Data classification

Public. Config URLs, dates and fixed status codes; no personal information. Representative data is
not read by this feature.
