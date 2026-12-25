# Region Provider Guide

This guide explains how the declarative region plugin system works and how to add civic data for your jurisdiction.

## Overview

The platform uses **declarative region plugins** — JSON configuration that describes where civic data lives on the web and what to extract. There is no scraper code to write. The AI-powered scraping pipeline analyzes page structure, derives extraction rules, and maps raw data to typed domain models. Structured data sources (REST APIs, bulk CSV/TSV downloads) are ingested directly without AI — the schema is declared in the config.

### Key Components

- **Region microservice** (`apps/backend/src/apps/region/`) — Data sync, storage, and GraphQL API
- **Region provider package** (`packages/region-provider/`) — Plugin loader, registry, declarative plugin bridge, example provider
- **Scraping pipeline** (`packages/scraping-pipeline/`) — AI structural analysis, manifest caching, Cheerio extraction, API ingest, bulk download, domain mapping
- **Common types** (`packages/common/src/providers/`) — `DeclarativeRegionConfig`, `DataSourceConfig`, `DataType`, domain models, and config utilities

## Architecture

```
┌─────────────────────────────────────────────────────────────────────┐
│                         PLATFORM                                    │
├─────────────────────────────────────────────────────────────────────┤
│                                                                     │
│  @opuspopuli/regions npm package (from opuspopuli-regions repo)     │
│  ├── federal.json    (always loaded — federal campaign finance)     │
│  ├── california.json (local plugin — state-specific civic data)     │
│  └── texas.json, ... (other regions)                                │
│       ↓ discovered via getRegionsDir(), synced to DB at startup     │
│                                                                     │
│  Database (region_plugins table)                                    │
│  └── DeclarativeRegionConfig JSON + enabled flag + sync state       │
│                                                                     │
│  packages/region-provider/                                          │
│  ├── discoverRegionConfigs() (reads + validates JSON files)         │
│  ├── PluginLoaderService (loads config, creates plugins)            │
│  │   ├── loadPlugin() — local region plugin                        │
│  │   └── loadFederalPlugin() — federal plugin (always loaded)      │
│  ├── PluginRegistryService (dual-slot: federal + local)             │
│  │   ├── registerFederal() / getFederal()                          │
│  │   ├── registerLocal() / getLocal()                              │
│  │   └── getAll() — returns all active plugins                     │
│  ├── DeclarativeRegionPlugin (bridges config → IRegionPlugin)       │
│  └── ExampleRegionProvider (built-in mock data for development)     │
│                                                                     │
│  packages/scraping-pipeline/                                        │
│  ├── PipelineService (routes by sourceType)                         │
│  │   ├── html_scrape → StructuralAnalyzerService → Cheerio         │
│  │   ├── api → ApiIngestHandler (paginated REST)                   │
│  │   ├── bulk_download → BulkDownloadHandler (ZIP/CSV/TSV)         │
│  │   └── pdf → PdfExtractHandler (text extraction + AI analysis)   │
│  ├── DetailCrawlerService (fetches detail pages for rich content)    │
│  ├── DomainMapperService (raw records → typed models)               │
│  └── SelfHealingService (re-analyzes when extraction fails)         │
│                                                                     │
│  packages/common/src/providers/config/                              │
│  └── resolveConfigPlaceholders() — resolve ${var} in configs        │
│                                                                     │
│  apps/backend/src/apps/region/                                      │
│  ├── RegionDomainService (loads plugins at startup, syncs data)     │
│  │   └── onModuleInit: read local stateCode → resolve federal      │
│  │       placeholders → load federal plugin → load local plugin     │
│  ├── BoundaryLoaderService (#804)                                   │
│  │   ├── loadAll(): boundaries → display geometry → map shapes   │
│  │   ├── TigerFetcher: Census TIGER MapServer GeoJSON               │
│  │   ├── GeoportalFetcher: arbitrary ArcGIS FeatureServer           │
│  │   └── upsert → jurisdictions (PostGIS geography column)          │
│  ├── GraphQL resolvers (queries + mutations)                        │
│  └── Database tables:                                               │
│      propositions, meetings, representatives,                       │
│      committees, contributions, expenditures,                       │
│      independent_expenditures, jurisdictions,                       │
│      bills, bill_co_authors, bill_committee_assignments, bill_votes │
│                                                                     │
└─────────────────────────────────────────────────────────────────────┘
```

## How It Works

1. **Config Discovery**: `RegionDomainService.onModuleInit()` discovers JSON config files from the `@opuspopuli/regions` npm package (via `getRegionsDir()`) and upserts them into the `region_plugins` table (config changes propagate on every restart; the `enabled` flag is never overwritten)
2. **Local Config Read**: The service reads the enabled local region's `stateCode` (e.g., `"CA"`) from the database
3. **Placeholder Resolution**: Federal config `${stateCode}` placeholders are resolved using `resolveConfigPlaceholders()` (e.g., `contributor_state: "${stateCode}"` becomes `contributor_state: "CA"`)
4. **Federal Plugin Loading**: `PluginLoaderService.loadFederalPlugin()` creates a `DeclarativeRegionPlugin` from the resolved federal config and registers it in the `federal` slot
5. **Local Plugin Loading**: `PluginLoaderService.loadPlugin()` creates a plugin from the enabled local config (e.g., California) and registers it in the `local` slot
6. **Sync**: When data sync runs, `getAll()` returns both plugins. Each plugin calls `pipeline.execute()` for its data sources
7. **Pipeline Routing**: The pipeline routes each data source by `sourceType`:
   - `html_scrape` (default) — AI structural analysis → Cheerio extraction
   - `api` — Paginated REST API calls → JSON response parsing
   - `bulk_download` — File download → ZIP extraction → delimited parsing with filters
   - `pdf` — PDF download → text extraction → AI text analysis → regex-based extraction
8. **Domain Mapping**: Raw records are mapped to typed domain models (`Proposition`, `Meeting`, `Representative`, `Committee`, `Contribution`, `Expenditure`, `IndependentExpenditure`)
9. **Storage**: Extracted data is upserted into the database

If no local plugin is configured in the database, the platform falls back to the built-in `ExampleRegionProvider` with mock data. The federal plugin always loads if its config exists.

## Adding a Region

### Step 1: Create a JSON Config File

Add a new file to the [`opuspopuli-regions`](https://github.com/OpusPopuli/opuspopuli-regions) repo under `regions/`. The filename should match the region name (e.g., `my-state.json`). CI will validate it against the JSON Schema and publish a new version of `@opuspopuli/regions`.

See `california.json` for a complete example:

```json
{
  "name": "my-state",
  "displayName": "My State",
  "description": "Civic data for My State from official government websites",
  "version": "1.0.0",
  "config": {
    "regionId": "my-state",
    "regionName": "My State",
    "description": "Civic data for My State",
    "timezone": "America/New_York",
    "stateCode": "NY",
    "dataSources": [
      {
        "url": "https://www.example.gov/ballot-measures",
        "dataType": "propositions",
        "contentGoal": "Extract ballot measures with title, description, and election date",
        "hints": ["Look for a table of measures", "Each row has a measure number"]
      },
      {
        "url": "https://www.example.gov/meetings",
        "dataType": "meetings",
        "contentGoal": "Extract scheduled committee meetings with date, time, and location",
        "category": "Legislature"
      },
      {
        "url": "https://www.example.gov/representatives",
        "dataType": "representatives",
        "contentGoal": "Extract legislators with name, district, party, and photo",
        "category": "Legislature"
      },
      {
        "url": "https://data.example.gov/contributions.zip",
        "dataType": "campaign_finance",
        "contentGoal": "Campaign contribution records",
        "category": "campaign_finance",
        "sourceType": "bulk_download",
        "bulk": {
          "format": "zip_csv",
          "filePattern": "contributions.csv",
          "columnMappings": {
            "COMMITTEE_ID": "committeeId",
            "DONOR_NAME": "donorName",
            "AMOUNT": "amount",
            "DATE": "date"
          },
          "filters": { "STATE": "NY" }
        }
      }
    ],
    "rateLimit": { "requestsPerSecond": 1, "burstSize": 3 },
    "cacheTtlMs": 900000,
    "requestTimeoutMs": 30000
  }
}
```

**Required fields:**

| Field | Description |
|-------|-------------|
| `name` | Unique identifier (matches filename without `.json`) |
| `displayName` | Human-readable name |
| `description` | Short description |
| `version` | Semver version string |
| `config.regionId` | Must match `name` |
| `config.regionName` | Human-readable name |
| `config.dataSources` | At least one data source |

**Important fields:**

| Field | Description |
|-------|-------------|
| `config.stateCode` | Two-letter US state code (e.g., `"CA"`). Used to scope federal data to this region — the federal plugin's `${stateCode}` placeholders are resolved to this value at startup. |

### Step 2: Enable the Plugin

On startup, the service auto-discovers JSON config files and syncs them to the database. New regions start **disabled** by default. Enable the plugin:

```sql
UPDATE region_plugins SET enabled = true WHERE name = 'my-state';
```

Only one local region can be **active** at a time — the active region is the top-level state plugin (`parentRegionId: null`) that backs `regionInfo`. Its county sub-plugins (`parentRegionId` set) are separate rows that can be enabled independently and in bulk; they feed county-level syncs rather than becoming the active region. The federal plugin is always loaded alongside the active local plugin.

#### Enabling via GraphQL (with cascade)

Instead of raw SQL, admins toggle a plugin through the `updateRegionPlugin` mutation. County sub-plugins ship **`enabled: false`** and reference their state via `parentRegionId` (which equals the parent's `name` — e.g. `california-sonoma.parentRegionId = "california"`). To light up a whole state's counties in one call, pass `cascade: true`:

```graphql
mutation {
  # Enable California AND every county under it (cascade descends one level).
  updateRegionPlugin(name: "california", enabled: true, cascade: true) {
    name
    enabled
    cascadedCount   # number of descendant plugins also toggled
  }
}
```

- `cascade: false` (the default) toggles only the named row — byte-for-byte the old single-row behavior. Backward compatible.
- `cascade: true` also runs an `updateMany` over every row where `parentRegionId = <name>`, applying the **same** `enabled` value. It works in both directions: `enabled: false, cascade: true` shuts the whole state off.
- `cascadedCount` reports how many descendants were touched (0 on a leaf plugin or when cascade is not requested).
- Cascaded children are reflected in subsequent scoped and unscoped syncs — the region-worker re-reads enabled plugins from the DB before every sync run, and the region service hot-swaps its active plugin in the same call.

Cascade currently descends exactly one level (state → county), matching the present hierarchy. There is intentionally **no parent-gate constraint** (enabling a child whose parent is disabled is not blocked) — see issue #886.

### Step 3: Restart and Sync

Restart the region service. It auto-syncs config files to the DB, resolves federal placeholders using the local region's `stateCode`, loads both plugins, and is ready:

```bash
pnpm start:region
```

Trigger a data sync via GraphQL:

```graphql
mutation {
  syncRegionData {
    dataType
    itemsProcessed
    itemsCreated
    itemsUpdated
    errors
    syncedAt
  }
}
```

### Step 4: Check the Quality Scorecard

A sync that succeeds can still leave a region's data wrong: a dropped supervisor, a news feed stored as a bio, meetings without agendas. The quality scorecard (#1617) measures what a sync stored against one bar. **A region joins the rollout only when its scorecard passes the gate.**

Run it once the region's syncs have finished. It's an admin-only query; in Postman it's **Region → Quality Scorecard (Admin)**:

```graphql
query RegionQualityScorecard($regionId: String) {
  regionQualityScorecard(regionId: $regionId) {
    regionId
    passesGate
    error
    areas {
      area
      status
      findings { checkId status measured threshold explainedBy sampleIds }
    }
  }
}
```

Pass the plugin name, such as `"california-san-mateo"`, or `null` for every enabled region. The query only reads data: it never syncs, and it never blocks a sync.

**Reading it**

- Each finding is `PASS`, `WARN` or `FAIL`, against the threshold in [`quality/thresholds.ts`](../../apps/backend/src/apps/region/src/domains/quality/thresholds.ts). That file also gives each threshold's reason and the UAT figure it came from. Some checks apply only to counties, such as seats counted against the districts that have shapes.
- `explainedBy` names the config declaration that accounts for a finding, such as `representatives:bio` or `campaign_finance:unavailable`. An explained finding still appears, so a reader can see what is missing and why.
- `sampleIds` lists record ids, never names, so a scorecard can be pasted into a PR.
- **The gate:** `passesGate` is `true` when no `FAIL` is left unexplained. A `WARN` never blocks, but say in the PR why it's there. A region the scorecard could not compute has an `error`, no areas, and does not pass; the region service log names the cause.
- Each sync also runs the checks for the areas it changed and records them on its job, as `qualityFindings` in `pipeline_jobs.result`. A sync that loses data says so on the job that lost it. The meetings-count drop compares one sync with the one before it, so it comes only from there; the scorecard shows the last meetings sync's finding.

**Clearing a `FAIL`**

Fix the config if the data can be read. If it can't, declare why, rather than deleting the source. A source that can't be read at all gets `"unavailable": { "reason", "checkedOn" }`. A field missing from a source that otherwise works gets an entry in that source's `gaps`, `{ "field", "reason", "checkedOn" }`. Each `reason` is one of `browser-check`, `scanned-behind-form`, `no-dates`, `login-required` or `not-found`. Pages show declarations to readers, so a missing field reads as "election dates", not as nothing.

A finding is explained only by these declarations:

| Check | Explained by |
|---|---|
| `representatives.members` | every representatives source `unavailable`. It counts members on districts that have a shape, so a district with no shape is `boundaries.district-shapes`' finding alone |
| `representatives.districts` | every representatives source `unavailable`, or a `districtBoundaries` gap |
| `boundaries.district-map`, `boundaries.district-shapes` | a `districtBoundaries` gap on a representatives source |
| `representatives.photos` | `unavailable`, or a `photos` gap |
| `representatives.contact` | `unavailable`, or gaps for all of `email`, `phone` and `website` |
| `bios.real` | `unavailable`, or a `bio` gap |
| `meetings.recent`, `meetings.count` | every meetings source `unavailable` |
| `meetings.agendas` | `unavailable`, or an `agendas` gap |
| `meetings.upcoming` | `unavailable`, or an `upcomingMeetings` gap |
| `propositions.election-date` | `unavailable`, or an `electionDate` gap |
| `propositions.text`, `propositions.text-partial`, `propositions.analysis` | every propositions source `unavailable` |
| `campaign_finance.data` | every campaign finance source `unavailable` |
| `boundaries.loaded` | nothing: load the region's boundary layers |

`unavailable` counts only when **every** source of that data type declares it. A gap counts when any source of that data type declares it. A bio is stored only when an official source is readable; a generated bio that just restates the card is not stored (D7). So a region with no readable bio source declares a `bio` gap rather than relying on generated bios.

**In the region's PR**

The opuspopuli-regions PR's **Verified on UAT** section includes the region's scorecard, run after the syncs: `passesGate`, then each finding that isn't `PASS`, with its `explainedBy`. A PR with an unexplained `FAIL` isn't ready to merge.

### Updating Config

Edit the JSON file and restart the service. Config changes propagate automatically on every restart (the `enabled` flag and sync tracking fields are preserved).

## Federal Plugin

The `federal.json` config is special — it is **always loaded** alongside the active local region plugin. It provides federal-level data (FEC campaign finance) scoped to the local region's state.

### Placeholder Resolution

Federal config uses `${stateCode}` placeholders that are resolved at startup using the local region's `stateCode`:

```json
{
  "api": {
    "queryParams": {
      "contributor_state": "${stateCode}"
    }
  }
}
```

When California (`stateCode: "CA"`) is the active local region, the federal plugin's API calls send `contributor_state=CA`, and bulk download filters compare against `STATE=CA`.

If no local region has a `stateCode`, the federal config loads with unresolved placeholders and a warning is logged.

The resolution utility (`resolveConfigPlaceholders()` from `@opuspopuli/common`) supports any `${variableName}` pattern, making it extensible for future variables like `${countyFips}`.

## Boundary Loading

The platform populates the `jurisdictions` table — counties, cities, state legislative districts, school districts, special districts — from a `boundarySources` block in the region config. Address resolution (Census-string + PostGIS point-in-polygon) then matches user addresses to their containing jurisdictions, which drives `myCountySupervisors`, `myRepresentatives`, and the personalized civic briefing.

### How it works

`BoundaryLoaderService` (`apps/backend/src/apps/region/src/domains/boundary-loader.service.ts`) reads the active plugin's `boundarySources` and dispatches to two fetchers:

- **TigerFetcher** — US Census TIGER/Line MapServer layers (counties, places, state senate/assembly districts, school districts)
- **GeoportalFetcher** — arbitrary ArcGIS FeatureServer URLs for region-specific boundaries TIGER doesn't cover (fire districts, water districts, transit districts, etc.)

Both fetchers paginate via `resultOffset`/`resultRecordCount`, return GeoJSON FeatureCollections, and produce idempotent `BoundaryRow` records the loader upserts on `fipsCode` (preferred) or `ocdId` (fallback). PostGIS geometry is written via `ST_Multi(ST_GeomFromGeoJSON(...))` for compatibility with the `geography(MultiPolygon, 4326)` column.

Two trigger paths:

1. **Boot-time auto-load** — `BoundaryBootService` (registered in the region service's app module only, not in the workers that also import `RegionDomainModule`) fires `loadAll()` in the background once Nest finishes wiring providers. Skips when jurisdictions are already populated (idempotent). Never blocks the health check; per-row failures are logged but never thrown.
2. **Admin mutation** — `refreshBoundaries(force: Boolean): RegionSyncJob!` enqueues a `boundaries` job on the region-sync queue, which the region worker runs, and returns the job. Poll `regionSyncJob(jobId)` for the outcome. Use `force: true` to override the skip-when-populated guard (after redistricting or when TIGER publishes a new vintage).

```graphql
mutation {
  refreshBoundaries(force: false) {
    jobId
    status
  }
}

query {
  regionSyncJob(jobId: "…") {
    status
    errorMessage
    results { itemsCreated itemsSkipped errors }
  }
}
```

After the boundary step, `loadAll()` also loads each layer's **display geometry** (a layer's optional `display` source in config, for maps only) and rebuilds the **map shapes** when their inputs changed (#1475). Two display layers of one type must have distinct, non-overlapping `fipsPrefix`es; overlapping ones are left out and reported.

### Disable boot-time load

Set `FORCE_RELOAD_BOUNDARIES=skip-boot` in the region service environment to bypass the boot-time fetch (only the region service runs it). The admin mutation still works. Useful in integration tests where the boot fetch would otherwise hit real TIGER/Geoportal URLs.

### Schema

A region's `boundarySources` lives at the top level of the JSON config alongside `dataSources`:

```json
{
  "config": {
    "regionId": "california",
    "stateCode": "CA",
    "fipsCode": "06",
    "boundarySources": {
      "ocdIdPrefix": "ocd-division/country:us/state:ca",
      "tigerLayers": [
        {
          "layer": "State_County/MapServer/1",
          "outFields": "GEOID,NAME",
          "jurisdictionType": "COUNTY",
          "level": "COUNTY",
          "nameField": "NAME",
          "ocdIdSegment": "/county:${name}"
        }
      ],
      "geoportalLayers": [
        {
          "url": "https://gis.water.ca.gov/arcgis/rest/services/Boundaries/i03_WaterDistricts/FeatureServer/0",
          "outFields": "OBJECTID,AGENCYNAME",
          "jurisdictionType": "WATER_DISTRICT",
          "level": "DISTRICT",
          "nameField": "AGENCYNAME",
          "ocdIdSegment": "/water_district:${name}"
        }
      ]
    },
    "dataSources": [ ... ]
  }
}
```

See the [`opuspopuli-regions` schema](https://github.com/OpusPopuli/opuspopuli-regions/blob/main/schema/region-plugin.schema.json) (`BoundarySourcesConfig`, `TigerLayerConfig`, `GeoportalLayerConfig`) for the full definitions and the supported placeholder set (`${fipsCode}`, `${stateCode}`, `${name}`, `${district}`).

OCD-ID compatibility note: `${name}` inside `ocdIdSegment` is normalized at substitution time (whitespace → underscore, lowercased) so "Alameda County" becomes `alameda_county` in the final OCD-ID. Inside `nameTemplate`, `${name}` is verbatim.

### Skip behavior

`refreshBoundaries` returns `skipped` set to one of:

- `no-active-plugin` — no region plugin loaded
- `no-boundary-sources` — plugin loaded but its config has no `boundarySources` block (or is missing `fipsCode`/`stateCode`)
- `already-populated` — jurisdictions table has rows and `force` was not set

Otherwise the load runs and the per-row tally lives on `counts` (`existing`, `upserted`, `failed`, `missingKey`).

## DeclarativeRegionConfig Reference

### Top-Level Fields

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `regionId` | `string` | Yes | Unique identifier (e.g., `"california"`) |
| `regionName` | `string` | Yes | Human-readable name (e.g., `"California"`) |
| `description` | `string` | Yes | Short description of the region |
| `timezone` | `string` | Yes | IANA timezone (e.g., `"America/Los_Angeles"`) |
| `stateCode` | `string` | No | Two-letter US state code (e.g., `"CA"`). Used to scope federal data. |
| `fipsCode` | `string` | No | Census FIPS code (2-digit state, 5-digit county, 7-digit place). Required when `boundarySources` is declared — used as the `${fipsCode}` placeholder in TIGER WHERE clauses. |
| `dataSources` | `DataSourceConfig[]` | Yes | Array of data source definitions |
| `boundarySources` | `BoundarySourcesConfig` | No | Civic-boundary geometry sources (TIGER + ArcGIS FeatureServer). Read by `BoundaryLoaderService` to populate the `jurisdictions` table. See the [Boundary Loading](#boundary-loading) section. |
| `rateLimit` | `object` | No | `{ requestsPerSecond, burstSize }` |
| `cacheTtlMs` | `number` | No | Cache TTL in milliseconds |
| `requestTimeoutMs` | `number` | No | Request timeout in milliseconds |

### DataSourceConfig Fields

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `url` | `string` | Yes | URL of the data source |
| `dataType` | `DataType` | Yes | `"propositions"`, `"meetings"`, `"representatives"`, `"campaign_finance"`, `"lobbying"`, or `"bills"` |
| `contentGoal` | `string` | Yes | Natural language description of what to extract |
| `sourceType` | `string` | No | `"html_scrape"` (default), `"bulk_download"`, `"api"`, or `"pdf"` |
| `category` | `string` | No | Sub-grouping (e.g., `"Assembly"`, `"campaign_finance"`) |
| `hints` | `string[]` | No | Additional hints for the AI structural analyzer |
| `rateLimitOverride` | `number` | No | Max requests/second for this source's hostname. Applied to the region-sync's per-host throttle (default 2 req/sec). E.g. `0.5` ⇒ 2000ms gap; `5` ⇒ 200ms gap. Lower this when you observe HTTP 503 from the source. See [async-workers.md](../architecture/async-workers.md#outbound-http-resilience-region-sync). |
| `bulk` | `BulkDownloadConfig` | No | Configuration for `bulk_download` sources |
| `api` | `ApiSourceConfig` | No | Configuration for `api` sources |
| `pdf` | `PdfSourceConfig` | No | Configuration for `pdf` sources |
| `billDiscovery` | `BillDiscoveryConfig` | No | Configuration for `bills` sources on legislature sites |
| `linkDiscovery` | `LinkDiscoveryConfig` | No | Hub navigation for `html_scrape` sources whose URL is a multi-level hub rather than the data page |
| `publicComment` | `PublicCommentConfig` | No | On a `meetings` source: read each upcoming meeting's agenda for how to give public comment. See [Public comment from agendas](#public-comment-from-agendas) |

### BulkDownloadConfig Fields

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `format` | `string` | Yes | `"tsv"`, `"csv"`, `"zip_tsv"`, or `"zip_csv"` |
| `filePattern` | `string` | No | For ZIP archives: filename to extract (e.g., `"itcont.txt"`) |
| `delimiter` | `string` | No | Column delimiter override (default: tab for tsv, comma for csv) |
| `headerLines` | `number` | No | Number of header lines to skip |
| `columnMappings` | `Record<string, string>` | Yes | Source column name to domain field name |
| `filters` | `Record<string, string>` | No | Row filter expressions (e.g., `{ "STATE": "CA" }`) |
| `batchSize` | `number` | No | Records per batch for streaming processing (default: 10,000). Each batch is mapped and persisted before the next is parsed, keeping memory bounded for large files. |

### ApiSourceConfig Fields

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `method` | `string` | No | HTTP method: `"GET"` (default) or `"POST"` |
| `apiKeyEnvVar` | `string` | No | Environment variable name containing the API key |
| `apiKeyHeader` | `string` | No | Query parameter name for the API key |
| `pagination` | `ApiPaginationConfig` | No | Pagination strategy |
| `resultsPath` | `string` | No | JSON path to items array (e.g., `"results"`, `"data.items"`) |
| `queryParams` | `Record<string, string>` | No | Static query parameters appended to every request |
| `excludeRecords` | `Record<string, string>` | No | Raw response field → regex; matching records are dropped before mapping, and the run reports how many (e.g. `{ "title": "^Test " }`) |
| `timezone` | `string` | No | IANA zone that decides `${year}` / `${previousYear}`; required when either is used |

### ApiPaginationConfig Fields

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `type` | `string` | Yes | `"offset"`, `"cursor"`, or `"page"` |
| `pageParam` | `string` | No | Query param name for page/offset |
| `limitParam` | `string` | No | Query param name for page size |
| `limit` | `number` | No | Items per page (default: 100) |

### PublicCommentConfig Fields

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `from` | `string` | Yes | The label the passage starts with, as the agenda prints it (kept). Literal text, not a pattern |
| `to` | `string` | Yes | The label of the section after the passage (not kept). Literal text |
| `language` | `string` | Yes | The agendas' language as a BCP 47 tag, e.g. `"en"`. The passage is shown word for word, so a page in another language marks it with this (WCAG 2.2, 3.1.2) |
| `dropLines` | `string[]` | No | Regular expressions for page furniture inside the passage (a footer, a running header), each matched against a whole line with its whitespace collapsed |

### BillDiscoveryConfig Fields

Required when `dataType` is `"bills"` for legislature sites (such as CA leginfo) where the search results page links to per-bill navigation hubs rather than directly to bill status or votes pages. Bypasses generic BFS crawling.

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `navLinkPattern` | `string` | Yes | Regex (as string) applied to the seed page HTML to extract bill IDs. Capture group 1 must yield the bill ID. |
| `statusPageTemplate` | `string` | Yes | URL path + query template for the bill status page. Use `{bill_id}` as placeholder; origin is prepended from the seed URL. Example: `"/faces/billStatusClient.xhtml?bill_id={bill_id}"` |
| `votesPageTemplate` | `string` | Yes | URL path + query template for the bill votes page. Same substitution rules. |
| `textPageTemplate` | `string` | No | URL path + query template for the bill text page. When set, the sync fetches this page to check the `"Date Published"` timestamp before running LLM extraction — bills whose stored `source_published_at` matches are skipped, avoiding a redundant LLM call for unchanged bills. |

### LinkDiscoveryConfig Fields

For `html_scrape` sources whose seed URL is a multi-level hub rather than the page holding the data — e.g. a county registrar `/elections` page that links to per-election pages, which in turn link to a "List of Local Measures That Have Been Filed" leaf (#1164). The pipeline fetches the seed once, follows each step's matching links in order (deterministic anchor matching, no LLM; same host as the seed, HTTPS only), and runs manifest derivation + extraction on the pages selected by the **final** step. Each leaf URL gets its own structural manifest, so a new election cycle's leaf cold-starts on first sight (0 rows with `pendingManifestAnalysis`, extraction from the next run) — the standard async-analysis behavior.

Same rationale as `billDiscovery`: blind `crawlDepth` BFS wastes `crawlMaxPages` on nav links and does not reliably reach a specific leaf, while the hub → leaf link *text* is stable across cycles even though the leaf URLs change every cycle.

**Staleness alarm:** a step matching zero links across every page it is applied to fails the source loudly (`success: false`, error in the sync diagnostics) instead of silently syncing 0 rows. Zero matches on just one of several pages (an election whose measures list isn't posted yet) is only a warning. When the alarm fires after a site restructure, the fix is a one-line pattern edit in the region config.

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `steps` | `LinkDiscoveryStep[]` | Yes | Ordered navigation hops. Step 1 applies to the seed page's links; step N to the links of every page selected by step N−1. |
| `maxLeafPages` | `number` | No | Cap on pages selected per level (default 5). Each leaf costs its own manifest + extraction pass. |

`LinkDiscoveryStep`:

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `textPattern` | `string` | Yes | Regex (case-insensitive) matched against each anchor's visible text, e.g. `"(Primary\|General\|Special) Election"`. |
| `hrefPattern` | `string` | No | Regex additionally matched against the anchor's resolved absolute URL. Both must match when set. |
| `select` | `"first"` \| `"all"` | No | Follow only the first matching link per page (default) or every matching link. |

Example (Sonoma County ballot measures):

```json
{
  "url": "https://sonomacounty.gov/administrative-support-and-fiscal-services/registrar-of-voters/elections",
  "dataType": "propositions",
  "linkDiscovery": {
    "steps": [
      { "textPattern": "(Primary|General|Special) Election", "hrefPattern": "/registrar-of-voters/elections/", "select": "all" },
      { "textPattern": "Local Measures That Have Been Filed", "select": "first" }
    ],
    "maxLeafPages": 4
  }
}
```

## Data Types

### Proposition

```typescript
interface Proposition {
  externalId: string;           // Unique ID from source (e.g., "prop-2024-1")
  title: string;                // Proposition title
  summary: string;              // Brief summary
  fullText?: string;            // Full text of the proposition
  status: PropositionStatus;    // 'pending' | 'passed' | 'failed' | 'withdrawn'
  electionDate?: Date;          // Election date
  sourceUrl?: string;           // Link to official source
}
```

### Meeting

```typescript
interface Meeting {
  externalId: string;    // Unique ID from source
  title: string;         // Meeting title
  body: string;          // Legislative body (e.g., "Senate", "Assembly")
  scheduledAt: Date;     // Meeting date/time
  location?: string;     // Physical location
  agendaUrl?: string;    // Link to agenda
  videoUrl?: string;     // Link to video recording
  publicComment?: AgendaPassage | null; // Read from the agenda (publicComment)
}
```

#### Public comment from agendas

A county board prints how to be heard (in person, remotely, in writing) in every meeting's agenda, and its remote details change with each meeting, so the platform reads them per meeting (#1495). Adding a county's is config only: give its `meetings` source a `publicComment` block.

```json
{
  "url": "https://webapi.legistar.com/v1/example-county/events",
  "dataType": "meetings",
  "sourceType": "api",
  "api": { "fieldMappings": { "EventAgendaFile": "agendaUrl" } },
  "publicComment": {
    "from": "PUBLIC COMMENT:",
    "to": "AGENDAS AND MATERIALS:",
    "language": "en",
    "dropLines": ["Page \\d+ of \\d+"]
  }
}
```

How it reads:

- after the source's meetings are mapped, the agenda of each upcoming meeting that has an `agendaUrl` (at most 10 a run, soonest first) is fetched, archived and parsed, as minutes PDFs are;
- the passage runs from `from` to `to`. Lines matching `dropLines`, and the extractor's page markers, are dropped, and lines the PDF layout wrapped are rejoined. The words are never changed;
- **when an agenda no longer holds the passage, or can't be fetched**, the meeting's instructions are cleared and the run logs a warning. Instructions that this meeting's agenda doesn't confirm are never shown, since last week's webinar ID cited to this week's agenda would be wrong. A `dropLines` pattern that doesn't compile is one warning, and that run reads no agendas;
- once a meeting has begun, its instructions are no longer served;
- the county page shows the passage under the next meeting, quoted, with its links and email addresses followable, and cites the agenda and the day it was read. With no passage, there's no comment line.

To find the labels, extract an agenda's text with the platform's PDF extractor (the regions repo's `sonoma-agenda-public-comment.spec.ts` shows how) and look for the heading that opens the instructions and the one after them. Record that text as a fixture beside a test, as Sonoma's is.

### Representative

```typescript
interface Representative {
  externalId: string;           // Unique ID from source
  name: string;                 // Full name
  chamber: string;              // Legislative chamber
  district: string;             // District identifier
  party: string;                // Political party
  photoUrl?: string;            // URL to photo
  contactInfo?: ContactInfo;    // Contact details
}

interface ContactInfo {
  email?: string;
  phone?: string;
  office?: string;
  website?: string;
}
```

### Committee

```typescript
interface Committee {
  externalId: string;
  name: string;
  type: CommitteeType;            // 'candidate' | 'ballot_measure' | 'pac' | 'super_pac' | 'party' | 'small_contributor' | 'other'
  candidateName?: string;
  candidateOffice?: string;
  propositionId?: string;
  party?: string;
  status: "active" | "terminated";
  sourceSystem: "cal_access" | "fec";
  sourceUrl?: string;
}
```

### Contribution

```typescript
interface Contribution {
  externalId: string;
  committeeId: string;
  donorName: string;
  donorType: "individual" | "committee" | "party" | "self" | "other";
  donorEmployer?: string;
  donorOccupation?: string;
  donorCity?: string;
  donorState?: string;
  donorZip?: string;
  amount: number;
  date: Date;
  electionType?: string;
  contributionType?: string;
  sourceSystem: "cal_access" | "fec";
}
```

### Expenditure

```typescript
interface Expenditure {
  externalId: string;
  committeeId: string;
  payeeName: string;
  amount: number;
  date: Date;
  purposeDescription?: string;
  expenditureCode?: string;
  candidateName?: string;
  propositionTitle?: string;
  supportOrOppose?: "support" | "oppose";
  sourceSystem: "cal_access" | "fec";
}
```

### IndependentExpenditure

```typescript
interface IndependentExpenditure {
  externalId: string;
  committeeId: string;
  committeeName: string;
  candidateName?: string;
  propositionTitle?: string;
  supportOrOppose: "support" | "oppose";
  amount: number;
  date: Date;
  electionDate?: Date;
  description?: string;
  sourceSystem: "cal_access" | "fec";
}
```

### Bill

```typescript
interface Bill {
  externalId: string;         // Stable key: sessionYear + measureTypeCode + number, e.g. "20232024AB1234"
  billNumber: string;         // Human-readable bill number, e.g. "AB 1234"
  sessionYear: string;        // Legislative session, e.g. "2023-2024"
  measureTypeCode: string;    // Maps to MeasureType.code from civics data: AB, SB, ACA, SCA, etc.
  title: string;
  subject?: string;
  status?: string;            // Lifecycle status string from the official source page
  currentStageId?: string;    // Resolved LifecycleStage id from civics data
  lastAction?: string;
  lastActionDate?: Date;
  fiscalImpact?: string;
  fullTextUrl?: string;       // URL to the bill's full text on the official source site
  authorExternalId?: string;  // Resolved by BillAuthorLinker against Representative.externalId
  authorName?: string;        // Raw author name from source page
  coAuthorExternalIds: string[];
  coAuthorNames: string[];
  committeeNames: string[];   // Raw committee names used for BillCommitteeAssignment linking
  votes: BillVote[];
  sourceUrl: string;
}
```

### BillVote

```typescript
type BillVotePosition = "yes" | "no" | "abstain" | "absent" | "excused" | "no_vote";

interface BillVote {
  billExternalId: string;
  representativeName: string;           // Raw member name from roll-call table
  representativeExternalId?: string;    // Resolved by BillAuthorLinker
  chamber: string;                      // "Assembly" | "Senate"
  voteDate: Date;
  position: BillVotePosition;
  motionText?: string;                  // e.g. "Do Pass" | "Do Pass as Amended"
  sourceUrl: string;
}
```

## Source Types

The `sourceType` field on `DataSourceConfig` determines the extraction strategy:

### html_scrape (default)

The AI-powered scraping pipeline for web pages. Use for government websites with HTML content.

1. **Structural Analysis** — AI (via Ollama LLM) analyzes the page's HTML structure and produces a `StructuralManifest` with CSS selectors and field mappings
2. **Manifest Caching** — Manifests are versioned and stored in the database. Cached manifests are reused when the page structure hasn't changed
3. **Cheerio Extraction** — The manifest's CSS selectors extract raw records from the HTML
4. **Self-Healing** — If extraction fails (e.g., the website changed its layout), the pipeline re-analyzes and creates a new manifest version
5. **Detail Crawling** (optional) — If items have a `detailUrl` field, the pipeline fetches each detail page to extract rich content (full text, bios, minutes). AI analyzes the first detail page and reuses rules for the rest. Supports both HTML detail pages and PDF documents (detected by `.pdf` extension or `%PDF` content prefix). Failures are soft — listing data is preserved even if a detail page can't be fetched

### api

Paginated REST API ingestion. Use for structured JSON APIs (e.g., FEC API).

- Supports `offset`, `cursor`, and `page` pagination strategies
- API keys are resolved from environment variables at runtime
- Extracts items from JSON responses using configurable `resultsPath`
- No AI needed — the response schema is defined in the config
- `${year}` and `${previousYear}` in `url` or `queryParams` resolve on every
  run from the region's wall clock (`api.timezone`), so a per-year archive such
  as PrimeGov's `ListArchivedMeetingsByCommitteeId?year=` stays current
  across New Year without a config edit
- `excludeRecords` drops records the API publishes but are not data, such as
  PrimeGov's "Test … Meeting" placeholders. The count of skipped records is a
  run warning, so a pattern that starts matching real records shows. An
  invalid pattern fails the source.

### bulk_download

File download and parsing. Use for bulk data exports (ZIP archives, CSV/TSV files).

- Downloads files with a 30-minute timeout for large archives (e.g., FEC indiv26.zip at 1.4GB)
- Extracts target files from ZIP archives using `filePattern`
- Parses delimited rows using `columnMappings`
- Applies row-level `filters` during parsing (e.g., filter by state)
- Processes records in batches (default 10,000) to keep memory bounded — each batch is mapped and persisted to the database before the next is parsed
- No AI needed — the file schema is declared in the config

### pdf

PDF text extraction with AI analysis. Use for government documents published as PDFs (schedules, reports, etc.).

1. **PDF Download** — Downloads the PDF directly, or follows a link from a gateway page (`followPdfLink: true`)
2. **Text Extraction** — Converts PDF to plain text using `pdf-parse`
3. **AI Text Analysis** — Sends the extracted text to the LLM, which produces regex-based extraction rules (`TextExtractionRuleSet`)
4. **Text Extraction** — `TextExtractorService` applies regex patterns and line delimiters to extract structured records from the text
5. **Domain Mapping** — Standard Zod validation and domain mapping

**Configuration:**

```json
{
  "url": "https://www.senate.ca.gov/publications/senate-daily-file",
  "dataType": "meetings",
  "sourceType": "pdf",
  "contentGoal": "Extract committee hearings with date, time, committee name, and room",
  "category": "Senate",
  "pdf": {
    "followPdfLink": true
  },
  "hints": [
    "This page links to a PDF — download the first .PDF link",
    "The PDF contains committee schedules organized by date"
  ]
}
```

**`PdfSourceConfig` fields:**

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `followPdfLink` | `boolean` | `false` | If true, treats the URL as a gateway page and follows the first PDF link |
| `skipPages` | `number` | `0` | Skip first N pages of the PDF |
| `maxPages` | `number` | all | Maximum pages to process |

## Writing Good Content Goals

The `contentGoal` field in `DataSourceConfig` is the primary input to the AI structural analyzer (used for `html_scrape` sources). Good content goals are:

- **Specific**: "Extract Assembly members with name, district number, party affiliation, and photo URL"
- **Descriptive**: Mention the expected HTML structure if you know it (tables, lists, cards)
- **Field-aware**: Name the fields you expect to find (matches the domain model)

Use the `hints` array for additional context:

```json
{
  "url": "https://example.gov/members",
  "dataType": "representatives",
  "contentGoal": "Extract legislators with name, district, party, and photo",
  "hints": [
    "Members are displayed in a card grid layout",
    "District numbers are prefixed with 'District'",
    "Party is shown as (D) or (R) after the name"
  ]
}
```

For `api` and `bulk_download` sources, the `contentGoal` is documentation-only — extraction is driven by the `api` or `bulk` config.

## Data Sync

The region microservice syncs data from all active plugins to the database using bulk upsert operations (batched in a database transaction for performance).

You can trigger a sync via GraphQL:

```graphql
# Sync all data types
mutation {
  syncRegionData {
    dataType
    itemsProcessed
    itemsCreated
    itemsUpdated
    errors
    syncedAt
  }
}

# Sync specific data types only
mutation {
  syncRegionData(dataTypes: [PROPOSITIONS, BILLS]) {
    dataType
    itemsProcessed
    itemsCreated
    itemsUpdated
    errors
    syncedAt
  }
}

# Limit AI-intensive operations during testing
# maxReps caps representative bio/committee-summary LLM cycles
# maxBills caps the number of bills processed per sync run
mutation {
  syncRegionData(maxReps: 5, maxBills: 20) {
    dataType
    itemsProcessed
    itemsCreated
    itemsUpdated
    errors
    syncedAt
  }
}
```

## Querying Data

Once synced, civic data is available via GraphQL:

```graphql
# Region info
query {
  regionInfo {
    id
    name
    description
    timezone
    supportedDataTypes
  }
}

# Propositions with pagination
query {
  propositions(skip: 0, take: 10) {
    items {
      id
      title
      summary
      status
      electionDate
    }
    total
    hasMore
  }
}

# Representatives filtered by chamber
query {
  representatives(chamber: "Assembly", skip: 0, take: 20) {
    items {
      name
      district
      party
      photoUrl
    }
    total
    hasMore
  }
}

# Bills with optional filters
query {
  bills(skip: 0, take: 20, measureTypeCode: "AB", sessionYear: "2023-2024") {
    items {
      id
      billNumber
      title
      status
      lastAction
      lastActionDate
    }
    total
    hasMore
  }
}

# Single bill with votes
query {
  bill(id: "...") {
    id
    billNumber
    title
    status
    authorName
    votes {
      representativeName
      chamber
      voteDate
      position
      motionText
    }
  }
}
```

## Version Compatibility

### Config Format Versions

Region config files use a `version` field (semver) to track the config format. The platform validates required fields on startup and rejects invalid configs.

| Config Version | Platform Version | Changes |
|----------------|-----------------|---------|
| `1.0.0` | 0.1.0+ | Initial format: `regionId`, `dataSources`, `contentGoal`, `sourceType` (`html_scrape`, `api`, `bulk_download`) |
| `1.1.0` | 0.1.0+ | Added `stateCode` for federal placeholder resolution, `category` field on data sources |
| `1.2.0` | 0.1.0+ | Added `sourceType: "pdf"` with `PdfSourceConfig`, `TextExtractionRuleSet` types |
| `1.3.0` | 0.1.0+ | Detail page crawling: items with `detailUrl` get rich content. Meeting `minutes`, Representative `bio` fields added |
| `1.4.0` | 0.1.0+ | Added `dataType: "bills"` with `BillDiscoveryConfig` (including optional `textPageTemplate` for skip-optimization). New DB tables: `bills`, `bill_co_authors`, `bill_committee_assignments`, `bill_votes` |
| `1.5.0` | 0.1.0+ | Added top-level `boundarySources` block (`BoundarySourcesConfig` + `TigerLayerConfig` + `GeoportalLayerConfig`). Replaces the previous manual `scripts/load-ca-boundaries.ts` script with a generic, config-driven loader (`BoundaryLoaderService`) wired to a boot-time hook and an admin `refreshBoundaries` mutation. See opuspopuli#804. |

### Required Fields (all versions)

**Outer envelope:** `name`, `displayName`, `version`, `config.regionId`, `config.dataSources` (at least 1)

**Each data source:** `url`, `dataType`, `contentGoal`

### Forward Compatibility

- New optional fields may be added in minor versions (1.x.0) — older configs continue to work
- Required field changes increment the major version — migration notes will be provided
- The platform logs warnings for unrecognized fields but does not reject them

### Updating Config Versions

When the config format changes, update the `version` field in your JSON file. The platform reads the config on every restart, so no migration tool is needed — just update the file and restart.

## Troubleshooting

### Plugin Not Loading

1. Check that the `region_plugins` table has an enabled row
2. Verify the config JSON has `regionId` and `dataSources` fields
3. Check the region service logs for loader errors
4. Ensure `ScrapingPipelineModule` is imported in the region module

### Federal Data Not Scoped to State

1. Verify the local region config has a `stateCode` field (e.g., `"CA"`)
2. Check the region service logs for "Resolving federal config placeholders" message
3. If no local config is enabled, federal data loads without state filtering

### Sync Returning Empty Results

1. Check the sync mutation response for errors
2. Review the region service logs for pipeline errors
3. Verify the data source URLs are accessible
4. For `html_scrape`: Check the structural manifest in the database — the AI may need better `contentGoal` or `hints`
5. For `bulk_download`: Verify `columnMappings` match the file's actual column names
6. For `api`: Check that `apiKeyEnvVar` is set in the environment and `resultsPath` matches the response structure
7. For `pdf`: Verify the URL returns a valid PDF, or if `followPdfLink` is set, that the gateway page contains a `.pdf` link

### Data Not Appearing in Frontend

1. Verify the sync completed via the mutation response
2. Query the data directly via GraphQL to confirm it's in the database
3. Check the frontend console for GraphQL errors

## Example Provider

The built-in `ExampleRegionProvider` (`packages/region-provider/src/providers/example.provider.ts`) returns mock data for development. It is automatically used when no local plugin is configured in the database.
