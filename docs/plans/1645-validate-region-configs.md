# #1645 — Validate region configs at runtime; skip only the bad files

| | |
|---|---|
| Issue | [#1645](https://github.com/OpusPopuli/opuspopuli/issues/1645) · part of epic #1637 · related #1173 |
| Plan approved | 2026-12-31, by Rodney Gagnon |
| Author | Rodney Gagnon, with Claude Code |
| Branches | `fix/https-election-sources-1645` (opuspopuli-regions) · `fix/validate-region-configs-1645` (opuspopuli) |
| Data classification | None. Region configs are public civic configuration; no CCPA personal information |
| Compliance profile | `us-state-privacy`, `soc2` (`.sdlc/compliance-profile.yaml`) |

## Why

`ConfigValidator` (scraping-pipeline) is exported but never called at runtime. Discovery
(`region-config-discovery.ts`) checks a handful of fields, casts the rest to
`DeclarativeRegionConfig`, and throws on the first bad file. `syncRegionConfigs` wraps the whole
discovery in one try and only warns, so one malformed county file stops every config from
syncing, fixes to the others included, and the service boots on stale DB configs with one WARN
line as the only signal. A config that passes the shape check but fails the semantic checks
(date windows, timezone, duplicate sources) loads, and fails at sync time instead.

## What we found first

- Running the full validator over all 60 configs in `@opuspopuli/regions` 1.0.126: **58 pass**.
  Alpine and Mariposa fail only on an `http://` elections source. Both pages serve the same
  content over https (checked 2026-12-31), and both regions are disabled on UAT.
- `initLocalPlugins` already catches a failed `buildPlugin` per row, so validating there skips
  only that region.
- region-provider deliberately does not depend on scraping-pipeline (`IPipelineService` exists to
  avoid it). Moving the validator into `@opuspopuli/common` would put zod in the frontend bundle,
  which imports common. So the validator is passed in.

## Design

### 1. opuspopuli-regions (`fix/https-election-sources-1645`, separate PR, lands first)

- Alpine and Mariposa elections sources to `https://`; their config versions 0.2.2 → 0.2.3.
- The schema's data-source `url` gains `"pattern": "^https://"`, as its layer URLs already have,
  so the repo's own CI rejects an http source before it reaches the platform. Verified: putting
  one http URL back fails `pnpm test`.

The monorepo's pin (`@opuspopuli/regions` 1.0.126) is **not** bumped here: the bump would also
take 16 releases of county changes, which is a rollout decision. UAT mounts the local regions
checkout, so it sees the fix at once. Until the pin moves, a production boot skips Alpine and
Mariposa (both disabled) with an ERROR line each — the intended behaviour, and honest.

### 2. region-provider — discovery skips bad files

- `discoverRegionConfigs(dir, { validate })` returns
  `{ configs, rejected: { file, errors[] }[] }` instead of throwing. Invalid JSON, a failed shape
  check and a failed `validate` each reject that file only.
- The existing shape checks stay (they guard the outer fields `validate` does not see).
- `RegionConfigValidator` type: `(config: unknown) => { valid; errors: { path; message }[] }`,
  which `ConfigValidator.validate` already satisfies.

### 3. region-provider — the loader requires the validator

- `RegionModule.forPlugins({ validateConfig })` takes it as a required option and provides it
  under a token to `PluginLoaderService`.
- `buildPlugin` and `loadFederalPlugin` run it and throw with every error named.

### 4. backend

- `region.module.ts` passes `ConfigValidator.validate`.
- `syncRegionConfigs` imports `ConfigValidator` itself (the backend already depends on
  scraping-pipeline), rather than injecting the token — that would have changed the service's
  constructor and every spec that builds it, for the same function.
- `syncRegionConfigs` upserts the good configs, logs one ERROR per rejected file naming its
  errors, and a summary: `Synced 58 region config(s); skipped 2 invalid: …`.

### 5. Tests

- Unit: discovery (bad JSON, missing field, failed validate — each with a good file beside it);
  loader (local and federal rejected with messages; valid built); sync (ERROR per file, summary).
- Integration (real `postgres_test`): one bad and one good file; the good one is upserted, the
  bad one is not, and the sync does not throw. Also: a region whose file goes bad keeps the row
  it had.
- Mutation-checked: removing the local check, the federal check, or discovery's use of the
  validator each fails a test.

### 6. UAT

- Before: run the validator over the enabled regions' stored configs — nothing running today may
  start failing.
- After: rebuild region, confirm a clean boot; then a deliberately broken file is skipped with
  an ERROR and the rest sync.

## Risk register

| Risk | Severity × likelihood | Mitigation |
|---|---|---|
| A config that runs today fails the stricter validator and its region stops loading | high × rare | 58/60 pass; the 2 are disabled and fixed in step 1; UAT check of enabled stored configs; per-region failure isolation |
| `discoverRegionConfigs` return shape changes | low × rare | One caller, updated in the same PR |
| An invalid file now leaves that region's DB row stale instead of blocking all | low × possible | ERROR per file plus the boot summary; stale-but-working beats all-blocked |
| Dependencies / licence | none | No new dependency |

No migration. No GraphQL change. Size S.

## Deploy notes

- **Before deploying to a node**, run the validator over that node's *enabled* stored configs
  (as done on UAT, 2026-12-31: 15/15 pass). The loader now checks DB rows too, so an enabled
  row that fails would stop loading that region (loudly, and only that region).
- Alpine's and Mariposa's stored rows keep their `http://` source until the
  `@opuspopuli/regions` pin moves past the fix; enabling either before then fails its load.
- `region-provider` is not published (no GitHub Packages entry), so the changed
  `discoverRegionConfigs` / `forPlugins` signatures have no outside consumers.

## Review follow-ups applied

- An unreadable subdirectory is reported as rejected instead of dropping its configs with no
  trace (a missing regions root still means "no configs"); tests for an unreadable file and
  directory.
