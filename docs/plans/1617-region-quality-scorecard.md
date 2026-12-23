# #1617 — Per-county quality scorecard and post-sync plausibility checks

| | |
|---|---|
| Issue | [#1617](https://github.com/OpusPopuli/opuspopuli/issues/1617) · relates to #1601 (county rollout), #1600 (data sources) |
| Plan approved | 2026-12-20, by Rodney Gagnon, D7 included |
| Author | Rodney Gagnon, with Claude Code |
| Branch | `feat/1617-region-quality-scorecard` |
| Data classification | Public civic records only, no personal information (see below) |
| Compliance profile | `us-state-privacy`, `soc2` (`.sdlc/compliance-profile.yaml`) |

## Why

The issue asks for plausibility checks after each sync. Most defects found in the county rollout
failed silently, and each sync reported success:

- **#1605:** Napa supervisors were stored with empty contact details.
- **#1607:** Napa and Solano had no district boundaries.
- **#1611:** a Sacramento supervisor was dropped.
- **#1612:** a Sacramento news feed was stored as a supervisor's bio.
- **#1615:** Alameda measures stored a submission form instead of their text.

Adding San Mateo on 2026-12-20 showed the second half of the need: a bar each county must meet before
the rollout moves on. Without one, gaps are found by accident. That day, the supervisors' bios were
page markup, then one line each. A cross-county look then found one-line generated bios in 6 of 10
counties, and for 104 of the state's 120 legislators.

UAT snapshot, 2026-12-20:

| County | Meetings | With agenda | Real bios | Photos | Measures (analysed) | Districts |
|---|---|---|---|---|---|---|
| Alameda | 762 | 760 | 5/5 | 5 | 36 (36) | 5 |
| Contra Costa | 96 | 94 | 0/5 | 0 | 0 | 5 |
| Lake | 811 | 777 | 0/5 | 5 | 8 (8) | not checked |
| Marin | 895 | 607 | 0/5 | 0 | 0 | 5 |
| Mendocino | 592 | 537 | 0/5 | 5 | 0 | 5 |
| Napa | 847 | 658 | 0/5 | 0 | 0 | 5 |
| Sacramento | 16 | 16 | 5/5 | 5 | 10 (10) | 5 |
| San Mateo | 549 | 299 | 5/5 | 5 | 29 (27) | 5 |
| Solano | 1,298 | 715 | 5/5 | 5 | 11 (11) | 5 |
| Sonoma | 522 | 436 | 0/5 | 5 | 15 (15) | 5 |

The generated bios are one line by design. The generator states only facts it finds in the source
data, and its fact check drops the rest, so with no source biography it can only restate the card.

## Decisions

| # | Decision | Why |
|---|---|---|
| D1 | One check registry. Each check is a pure function over per-region aggregates, returning a finding: check id, data type, `PASS`/`WARN`/`FAIL`, measured value, threshold, sample record ids | The per-sync warning and the scorecard can never disagree |
| D2 | All thresholds in one file, each with its reason and the UAT measurement it came from | Issue principle |
| D3 | Seat count = the number of the county's supervisorial districts with shapes. No new config field. *Refined 2026-12-22 (review):* members are counted on those seats only, so a held district with no shape fails `boundaries.district-shapes` alone, which its `districtBoundaries` gap explains | No per-region code or data |
| D4 | A `FAIL` covered by a declared gap or unavailable source (#1600) is **explained**. The rollout gate is "no unexplained FAIL"; `WARN` never blocks | Honest gaps pass; silent ones don't |
| D5 | Checks never block a write. Findings go to `pipeline_jobs.result.qualityFindings`, a metric per check, and logs with record ids only | Issue principles; log hygiene (#1510) |
| D6 | The scorecard is an admin GraphQL query, run from Postman like the syncs. No page | Internal tooling |
| D7 | **Approved 2026-12-20.** With no readable biography source, store **no** bio rather than a one-line generated one. The card links the official page, and a declared `bio` gap says why. A generated bio is kept only when its surviving claims say more than the card (name, district, chamber, party) | A sentence restating the card is not a biography; saying what is missing matches #1600 |

## The bar (starting thresholds, tuned in subtask 6)

Each value, its reason and the UAT measurement behind it are in
`apps/backend/src/apps/region/src/domains/quality/thresholds.ts` (D2).

| Area | FAIL | WARN |
|---|---|---|
| Representatives | Members ≠ seats (a county with a district map); no members at all (the state, or a county without a map); a member with no district, or one the map lacks | Photos on < 80% of members; no member with any email, website or office phone (#1605) |
| Bios | — | A member with no real bio and no declared `bio` gap. Real: read from a source (not generated), passes the sync's junk check, has no markup, and has at most half its words in runs of over 80 words without a sentence end |
| Meetings | No meeting in the last 60 days; count drops > 50% against the previous sync | Agendas on < 80% of the last 12 months' meetings; no upcoming meeting known within 30 days |
| Measures (readable source) | A measure with no election date, or text under 500 characters | Text under 25% of the region's median, with 3 or more measures (#1615); a measure with no analysis, or a failed one |
| Boundaries | A configured layer that loaded no shapes (#1607); a county district with no shape; a county with no district map | — |
| Campaign finance | — | No items in the latest read of any source |

A finding is **explained** when the region's config accounts for it: every source of the data type
declared unavailable, or the specific gap declared (`photos`; `bio`; `agendas`; `upcomingMeetings`;
`districtBoundaries`; `email`, `phone` and `website` together for contact).

### Changes from the approved bar, made in subtask 1

Each change came from measuring UAT before setting the threshold.

- **Bios: no 400-character floor.** The state's 13 scraped Senate bios are real prose of 168–375
  characters; the floor would have flagged them all. Junk is told from prose by structure instead:
  every real scraped bio has at most 0.33 of its words in long unpunctuated runs (a committee list),
  while a page dump (#1612) is nearly all one run.
- **Measures: a relative text check.** #1615's partial packets held 1,132–5,107 characters, above the
  500 floor, so that floor alone would not have caught the defect it was written for. They were 3–14% of
  Alameda's median; the new WARN is under 25%.
- **Contact: any contact, explained by declared gaps.** "A source that maps them" can't be read from
  config reliably: Napa's broken mapping (#1605) named `website`, not `contactInfo.website`. The check
  now warns when no member has any contact, unless the county declares all three contact gaps.
- **Seats: counties only.** The state's chambers don't name the boundary layer their districts
  come from, so the state is held to "has members", not to a seat count.
- **Boundaries: a county must have a district map, or declare the gap.** Lake has none and declares
  `districtBoundaries`; a county with neither would otherwise pass silently.

## Subtasks

1. **Check registry and thresholds.**
   - New directory `apps/backend/src/apps/region/src/domains/quality/`: `checks.ts` (pure functions),
     `thresholds.ts`, `quality-aggregates.service.ts` (one aggregate query per area, by region).
   - Tests: a passing and a failing fixture per check, and a replay fixture for each defect listed
     under "Why".
2. **Run the checks after each sync** (`region-sync.processor.ts`, through `QualityRecorderService`).
   - Check the region and data types just synced; write the findings into `pipeline_jobs.result`.
   - Add a `region_quality_findings{region,check,status,explained}` gauge.
   - Logs carry record ids only, and `log-hygiene.spec.ts` stays green.
   - *As built:* the checks run in the region-worker's processor, which writes the job's result;
     `region-sync.service.ts` never sees `pipeline_jobs`. `result` is an array of per-region,
     per-type sync results, so each entry carries its own `qualityFindings`, limited to the areas
     its type changes. A meetings entry also records `meetingTotal`, which the next meetings sync
     reads for the drop check (`meetings.count` measures a share, so the total can't be read back
     from it). A boundaries load draws every enabled region's map, so its one entry holds every
     region's boundary findings, each naming its region. The gauge gained `explained`, so the
     rollout gate is one series: `status="FAIL", explained="false"`.
3. **Scorecard query.**
   - Admin-only `regionQualityScorecard(regionId: String)`; all enabled regions when omitted.
   - Returns, per region and area: status, findings, and whether a `FAIL` is explained.
   - Region subgraph models and resolver; confirm the gateway composes.
   - Add a Postman request.
   - Tests: resolver spec, and an integration test on `postgres_test`.
   - *As built:* a separate `RegionQualityResolver` and `QualityScorecardService`. Each scorecard
     lists all six areas and has a `passesGate` flag (no unexplained `FAIL`). The meeting drop compares
     one sync with the one before, so the scorecard can't run it on its own; it shows the
     `meetings.count` finding the region's last meetings sync recorded, so the two never disagree
     (D1). Composition checked on UAT 2026-12-21: the gateway validates the new type and the region
     guard rejects a signed-out caller.
4. **A `bio` gap.**
   - Add `bio` to the regions schema's gaps vocabulary.
   - Add it to the frontend's `KNOWN_GAPS` and the en/es locales.
   - *As built:* frontend only. The regions schema has no gap vocabulary: a gap's `field` is free text,
     and only the frontend turns known fields into reader text, so `bio` gaps need no schema change
     and are declared in subtask 7. `email` was added too: `representatives.contact` accepts
     email, phone and website gaps as its explanation, and a declared email gap read as "some
     details".
5. **Bio fallback (D7).**
   - The bio generator stores no bio when its surviving claims only repeat card facts.
   - The representative view shows the official-page link and the gap line instead.
   - Tests: generator spec, component test, a11y test.
   - *As built:*
     - "Says more than the card" is a surviving claim of `origin: 'training'`. The prompt's only
       input is the card (name, jurisdiction, district, party), so a `source` claim can only restate
       it. On UAT (2026-12-21) this removes 135 of 136 AI bios; the one kept has a training claim.
     - A card-only answer is recorded as a decline, like a vacant seat: its key is stored, so it is
       not asked again until the input changes, and an AI bio already stored is cleared.
     - A tier-2 salvage (claims lost) is `failed`, not declined: unknown is not card-only, so the
       next sync asks again.
     - `BIO_GENERATOR_VERSION` is now `bio-2`, so every stored AI bio is regenerated once and judged.
     - The view replaces "No biography on file. X represents District N…" — itself the card
       restated — with a gap line and a link to the member's own page (`contactInfo.website`,
       else the roster `sourceUrl`). Strings are in `locales/{en,es}/region.json`.
     - The new page a11y test turns off `heading-order` for that page only. The four detail pages
       put h3 section titles straight under the h1, with h4s beneath; this predates #1617 and needs
       its own restructuring (#1623).
6. **Backtest and tune.**
   - Run the checks against UAT (10 counties and the state), tune the thresholds, and record each
     remaining finding here with its reason.
   - Confirm every replay fixture still flags its defect (issue acceptance).
   - *As built (backtest 2026-12-21, UAT, read-only):* every county passes the gate; the state
     stops on one finding, which subtask 7 declares. All six replay fixtures still flag their
     defect.
     - **Tuned — `meetings.upcoming`.** As "a meeting within 30 days" it warned in 8 of 10
       counties, each of which had met in the last 14 days. Boards meet every 2–5 weeks (longest
       gap in the last year 20–36 days per county) and post agendas days ahead, so nothing posted
       ahead is normal between meetings. It now warns only when nothing is posted ahead and the last
       meeting is over 42 days old (`upcomingGraceDays`): the early warning before
       `meetings.recent` fails at 60.
     - **Explainer added — `propositions.election-date`.** The state's 48 undated measures are the
       Attorney General's proposed initiatives (`oag.ca.gov`), which have no election until they
       qualify. The data cannot yet tell them from qualified measures (#1040, criterion 2), so the
       check accepts a declared `propositions:electionDate` gap; the state declares it in
       subtask 7.
     - The remaining findings, recorded as they stand:

       | Region | Check | Status | Reason |
       |---|---|---|---|
       | State | `bios.real` 16 of 120 | WARN | Subtask 7 (Assembly biography pages not reached) |
       | Contra Costa, Lake, Marin, Mendocino, Napa, Sonoma | `bios.real` 0 of 5 | WARN | Subtask 7: a source or a declared `bio` gap each |
       | Marin, Napa | `representatives.photos` 0 | WARN | Sites block us (#1601); subtask 7 declares |
       | Marin, Sonoma | `representatives.contact` 0 | WARN | Subtask 7: declare email/phone/website gaps or configure |
       | Solano | `meetings.agendas` 0.49 | WARN | Real. Planning Commission (0 of 19) and Airport Land Use Commission (0 of 9) publish no agenda through Legistar; the board is at 23 of 31 |
       | State, Lake, Sacramento | `propositions.text-partial` 6, 2, 1 | WARN | Mixed, as a WARN should be. Real: Sacramento Measure F holds only its ballot question; 25-0012A2 read only the AG cover letter (pages 2–9 empty, likely unOCR'd scans). Complete but short: Lake Measure T, ACA 21 |
       | San Mateo | `propositions.analysis` 2 | WARN | Measures D (no_json) and CC (parse_error), known |
       | Lake | `boundaries.district-map` | FAIL, explained | Declared `districtBoundaries` gap |
       | Every county | `campaign_finance.data` | WARN, explained | Declared `unavailable` |

     - **Checked and not a defect:** Solano stores 506 meetings with a UTC date a day after its
       title. Every one is a 5–7 PM Pacific meeting; in Pacific time all match.
     - **Found, outside the checks:** all 117 measures on the platform are from the 3 Nov 2026
       election and all are still `pending`; no outcome is recorded anywhere. Not a quality check
       today; raised separately.
7. **Bio-source audit** (regions repo).
   - Regions: Lake, Mendocino, Sonoma, Contra Costa, Marin, Napa, and the state's legislators.
   - Each gets a configured source, as for San Mateo (district page plus linked bio page), or a
     declared `bio` gap with its reason.
   - Blocked sites (Contra Costa, Marin, Napa) are declared, never worked around (#1601 decision).
   - Starts with why most Assembly members' biography pages are not reached.
   - *As built (2026-12-21; regions `feat/bio-sources-and-gaps-1617`, 071d735 and 6af3d19):* each
     source was checked from this machine with Node's default user agent, paced 4 s apart, and
     each new plan was trialled with the real `DetailCrawlerService` and the sync's own bio filter
     before it was written.

     | Region | Before | Now | How |
     |---|---|---|---|
     | Senate | 16 of 40 | 38 of 40 (trial) | Home pages hold no bio. Read each site's linked biography page instead; three theme selectors and three narrow chrome trims. Misses: sd13 (an empty body field comes first), sr04 (a new page layout) |
     | Assembly | 0 of 80 | 58 of 80 expected | The configured plan works today for the Democratic caucus sites (trial: Seo, Cerros). The Republican caucus sites (22) answer a Cloudflare challenge: `bio` gap, `browser-check`. Why the October syncs stored none is not reconstructable; the next sync shows it |
     | Sonoma | 0 of 5 | 3 of 5 (trial) | District page → its "Biography" link → `#content .body-copy`. Districts 3 and 4 link no biography page; their URLs are not guessed. The district link is now mapped as `contactInfo.website`, which was silently dropped as `website` |
     | Contra Costa, Marin, Napa, Mendocino | 0 | gap | Sites behind a browser check (#1601): `bio`, plus Marin's photos, email, phone and website and Napa's photos |
     | Lake | 0 | gap | The directory entry describes the district, not the supervisor: `bio`, `not-found` |

     - The state's proposed initiatives declare `electionDate`, `no-dates` (subtask 6). The
       frontend names it "election dates" (b80a7d57).
     - **The state roster on UAT predates the 2027–28 session** (last synced 2026-10-28; the
       Legislature reconvened 2026-12-07). District sites already redirect to the new members' (a66
       → Seo), so the next sync replaces each seat's member; records are keyed by seat, and D7
       judges the old AI bios once more because their input changed.
     - Read-only scorecard after the change: every enabled region passes the gate.
   - *Added (2026-12-22): bios keep the page's formatting.* With real bios stored, each read as
     one block of text (the Senate's ran to 6,000+ characters). Not in the approved plan; done
     because a stored official bio is what D7 leaves a reader with.
     - The bio field is read in paragraphs: block tags become blank lines, list items keep a
       `• ` mark, and the gap a link leaves before punctuation is closed. Every other field, and
       the one-line text prompts hash, is unchanged.
     - The sync keeps the paragraphs. Region trim and noise patterns are compiled so a literal
       space matches any whitespace (`compileBioPattern`). A page's title block ("Biography /
       Senator / Sasha Renée Pérez") is dropped before and after the patterns, only when it ends
       in a line that is the name alone (`cleanScrapedBio`); taglines above prose stay.
     - The page shows paragraphs, short unpunctuated lines as bold subheadings (text, not
       heading elements, #1623), and list items as a list.
     - UAT, after the syncs: the state's 107 bios and Sonoma's 3 all open with their text; 108
       are in paragraphs and 8 have lists. Two Senate openings needed region trims (regions
       `fix/senate-bio-language-link-1617`).
8. **Make the bar the rollout gate.**
   - Add a scorecard step to `docs/guides/region-provider.md`.
   - Each county PR's "Verified on UAT" section includes its scorecard, with no unexplained `FAIL`.
   - *As built:* "Step 4: Check the Quality Scorecard" in the guide covers:
     - running the query, reading `passesGate` and `explainedBy`, and the per-sync `qualityFindings`;
     - which declaration explains each check;
     - what the regions PR must show.

Order: 1 → 2 → 3, then 4 → 5, then 6, then 7, then 8. The San Mateo branches
(`fix/empty-detail-plan-1601` and the regions branch `feat/san-mateo-county-sources`) ship first.

## Migrations, GraphQL, data

- **Migrations:** none. Findings live in `pipeline_jobs.result` (JSON).
- **GraphQL:** one admin query and its models in the region subgraph, so federation composition at
  the gateway must be checked. The frontend does not call it, so its schema snapshot is unchanged
  unless the snapshot covers every type.
- **Data classification:** the checks read public civic records: officials' public profiles,
  meetings, measures. They read no resident personal information under CCPA.
  - Findings and logs carry record ids, never names, emails or addresses.
  - No new data goes to a model; D7 only stops storing a generated output.

## Risk register

| Risk | Severity × likelihood | Mitigation |
|---|---|---|
| False positives teach operators to ignore warnings | medium × likely | Thresholds from real data; backtest (subtask 6); every remaining finding explained |
| D7 visibly removes bios readers see today | medium × likely | Approved 2026-12-20; only card-restating bios go; the official link and gap line replace them |
| The bio audit tempts working around bot protection | high × possible | #1601 decision holds: declare a gap, never evade |
| Federation composition breaks | medium × rare | Gateway composition checked on UAT and in CI |
| Names or emails reach logs or findings | medium × rare | Record ids only; `log-hygiene.spec.ts` enforces it |
| Aggregate queries slow a sync | low × possible | Region-scoped queries on existing indexes, once per sync |
| The gate slows the rollout | low × likely | Intended; `WARN` does not block, and declared gaps count as explained |
| Licence conflict (AGPL-3.0) | low × rare | No new dependencies |

## Effort

About 6–8 focused sessions:

| Subtasks | Sessions |
|---|---|
| 1–3 | about 3 |
| 4–5 | about 1.5 |
| 6 | about 0.5 |
| 7 | 2–3 (probing is paced at 3–4 s per request) |
| 8 | small |

## Backtest results

_Filled in by subtask 6._
