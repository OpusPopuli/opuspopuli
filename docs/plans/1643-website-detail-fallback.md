# #1643 — The website is a detail page only when the source declares detailFields

| | |
|---|---|
| Issue | [#1643](https://github.com/OpusPopuli/opuspopuli/issues/1643) · part of epic #1637 · related #1612, #1634, #1642 |
| Plan approved | 2026-12-31, by Rodney Gagnon |
| Author | Rodney Gagnon, with Claude Code |
| Branch | `fix/website-detail-fallback-1643` |
| Data classification | None new. Representative bios and contact details are public information about public officials, already stored; no CCPA personal information |
| Compliance profile | `us-state-privacy`, `soc2` (`.sdlc/compliance-profile.yaml`) |

## Why

`enrichWithDetails` gave every item with no `detailUrl` its `contactInfo.website` as one, for
every source. For a source with no declared `detailFields`, the crawler's plan for that page is
an AI guess about an arbitrary site: a district newsletter, a staff directory, a campaign site.
#1612 showed where that ends: a news feed's widgets stored as a supervisor's biography.

## Measured before planning (regions `main`, UAT, 2026-12-31)

Every representatives source in `@opuspopuli/regions`:

| Sources | Detail page from | `detailFields` | Affected? |
|---|---|---|---|
| Contra Costa, Marin, Napa, San Francisco, Santa Clara | (none — `api` sources never reach the detail crawler) | — | No |
| Alameda, Santa Cruz | a mapped `detailUrl` | declared | No |
| Solano, Sacramento, Sonoma, San Mateo, State Senate | the website fallback | declared | No — keep working unchanged |
| State Assembly | its roster's own detail link | declared | No |
| **Lake** | the website fallback — each supervisor's staff-directory entry (`/m/directory/employee?eid=…`) | **none** | **Yes — stops being crawled** |

Lake's five supervisors have empty bios on UAT, so the guess produced nothing there yet; nothing
stopped it producing directory text.

## Design

Keep the fallback, and gate it on the source declaring `detailFields` (an empty `{}` counts: the
crawler then fetches nothing, per `readsNothing`).

- Without `detailFields`, an item with no `detailUrl` is not crawled. One log line per source says
  how many items were skipped and why.
- A `detailUrl` the source maps itself is crawled as before: it is a choice made in config.

Chosen over the issue's per-source `detailFromWebsite: true` flag. Every source that relies on the
fallback today already declares `detailFields`, so this needs no schema change and no ordering
between the two repos; the flag would have dropped those five sources' bios if this repo shipped
before their configs changed. With declared selectors the crawler reads only what they name, and
#1642 reports it when they stop matching.

## Out of scope

- An AI-derived plan for a mapped `detailUrl` with no `detailFields` (a deliberate config link).
- Moving bio patterns to the region (#1634); the inline derivation prompt (#1644).

## Tests (`packages/scraping-pipeline/__tests__/pipeline.spec.ts`)

No `detailFields` → not crawled, rows kept · one skip line with the count · declared → crawled ·
flat `"contactInfo.website"` key · `{}` counts as declared · mapped `detailUrl` still crawled with
no `detailFields` · no website → no line. The first two fail against the previous code.

## Risk register

| Risk | Severity × likelihood | Mitigation |
|---|---|---|
| A source relying on the fallback loses its bios | medium × rare | Inventory above: all five declare `detailFields`; UAT run on each |
| A future county config omits `detailFields` and gets no bios | low × possible | The skip line names the source and the reason; the scorecard (#1617) shows missing bios |
| AI-derived manifests (no static manifest) mapped a homepage link to `website` and lose that crawl | low × possible | Intended: that crawl was the AI guess this issue removes |

## UAT verification

2026-12-31, region-worker built from this branch, jobs `uat1643-*` (representatives) for Lake,
Solano, Sacramento, Sonoma, San Mateo and California, plus the `manifest_ready` California
follow-up (Assembly manifest v24). All completed.

- **Lake:** `5 item(s) from https://www.lakecountyca.gov/1116/Board-of-Supervisors have a website
  but no detail link; not crawled, because the source declares no detailFields`. No request to
  `/m/directory/employee` in the worker log.
- **Fallback sources** (Solano, Sacramento, Sonoma, San Mateo, Senate) crawled as before. Per region
  and chamber, the row count, bios over 200 characters, total bio length and email count are
  identical to the baseline taken before the run:

| Region | Chamber | Rows | Bios | Bio chars | Emails |
|---|---|---|---|---|---|
| california | Assembly | 80 | 68 | 146,306 | 0 |
| california | Senate | 40 | 39 | 124,238 | 0 |
| california-lake | Board of Supervisors | 5 | 0 | 0 | 5 |
| california-sacramento | Board of Supervisors | 5 | 5 | 13,996 | 4 |
| california-san-mateo | Board of Supervisors | 5 | 5 | 9,923 | 0 |
| california-solano | Board of Supervisors | 5 | 5 | 11,282 | 0 |
| california-sonoma | Board of Supervisors | 5 | 3 | 5,554 | 0 |

- Warnings were the pre-existing ones only: San Mateo's `bio` empty on 4/5 primary pages (bios come
  from `secondaryDetail`, #1642), asmrc.org secondary fetch failures, Senate secondary bio misses.
