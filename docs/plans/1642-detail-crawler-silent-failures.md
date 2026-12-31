# #1642 — Detail crawler: no markup on a failed plan, and misses that say so

| | |
|---|---|
| Issue | [#1642](https://github.com/OpusPopuli/opuspopuli/issues/1642) · part of epic #1637 · related #1608, #1612 |
| Plan approved | 2026-12-29, by Rodney Gagnon (escalation rule: all declared fields) |
| Author | Rodney Gagnon, with Claude Code |
| Branch | `fix/detail-crawler-silent-failures-1642` |
| Data classification | None new. Representative bios and contact details are public information about public officials, already stored; no CCPA personal information |
| Compliance profile | `us-state-privacy`, `soc2` (`.sdlc/compliance-profile.yaml`) |

## Why

The detail crawler fails silently in two ways:

1. `resolveExtractionPlan` returns `null` both for "this page is PDF or text" and for "the AI plan
   could not be derived on an HTML page". The caller reads both as text mode and stores the page
   **with its markup** as the item's content (a bio, minutes, a measure's text), then caches the
   empty plan, so the rest of the run degrades with it.
2. A declared `detailFields` selector that matches nothing records nothing. Only a selector that
   throws does. A county site redesign stops every bio updating and the run looks healthy.

## Measured before planning (UAT, 2026-12-29)

Seven sources declare `detailFields`, all representatives (california Assembly and Senate, Alameda,
Sacramento, San Mateo, Santa Cruz, Solano, Sonoma). The issue's rule, "a source fails when any one
declared field misses on ≥ 50% of items", would fail the Senate on every sync:

- `contactInfo.email` (`a[href^=mailto]`) is set for 0 of 40 senators, and a senator's page (sd18)
  carries no mailto link at all — the Senate uses contact forms. The field is legitimately absent,
  not broken.

So a single field's miss is a visible warning, and a source fails only when **every** declared
field misses on ≥ 50% of items, the signature of a redesign (decided 2026-12-29).

## Design

### 1. Plan resolution names its outcome (`detail-crawler.service.ts`)

`resolveExtractionPlan` returns one of:

| Outcome | When | Item gets |
|---|---|---|
| `declared` | the source declares `detailFields` | the declared selectors |
| `derived` | an AI plan was derived from an HTML page | the derived selectors (text dump if they match nothing, as today) |
| `text` | the page is PDF or plain text | its text, as today |
| `failed` | HTML page, and derivation failed | **nothing**, and a warning |

On `failed` nothing is cached: the next item tries again, up to `MAX_PLAN_ATTEMPTS = 3` per run,
after which the remaining items skip derivation with one warning. An LLM outage costs three
attempts, not one per item, and never stores markup.

### 2. Declared misses are counted

Per declared field, across items whose primary detail page was fetched: a value that is absent,
empty, or an empty array is a miss. After the run:

- A field missing on ≥ 50% of items → `detail_field_miss` (with `missRatio`), the shape the list
  extractor already uses for `field_miss`, plus a warning on the result. (Detail enrichment runs
  after validation, so the crawler adds the warning itself, as it does for `detail_field_error`.)
- Every declared field missing on ≥ 50% → one `detail_plan_miss` as well.

A source that declares a single field has that field as its every field, so half its pages giving
nothing fails it: it read nothing from them (Sacramento, Alameda, Solano and Sonoma declare one
field each). A selector that throws is reported once, as `detail_field_error`, and still counts
toward `detail_plan_miss`. A text or PDF page read under a declared plan is not counted.

Two new `SelectorFailure` kinds in `@opuspopuli/common`. Secondary-detail fields are not counted:
they already warn per item, and their absence is normal (a member with no website).

### 3. A redesign fails the source (`declarative-region-plugin.ts`)

After `pipeline.execute`, a result carrying `detail_plan_miss` is reported through the existing
`reportSourceFailure` (#1595), so the job's errors name it — and its items are still returned and
persisted, as a partly read source's are. The roster (names, districts) is still right; only the
detail content is suspect.

## Out of scope

- The inline prompt in `deriveExtractionPlan` — #1644, which edits the same function next.
- The text dump for AI-derived plans that match nothing (a guess, as #1612 describes) — unchanged.
- `contactInfo.website`'s detail-crawl fallback — #1643.

## Tests

- No stored content contains markup when derivation fails (replacing `toBeDefined()`).
- `failed` is retried on the next item, capped at three, and caches nothing.
- `text` still stores PDF text.
- The miss threshold: one field at 50% warns; below it, nothing; every field at 50% adds
  `detail_plan_miss`; fetch failures are not counted as misses.
- The plugin reports a `detail_plan_miss` source as failed and still returns its items.
- UAT: a representatives sync of california and the six counties, recording what is flagged.

## Risk register

| Risk | Severity × likelihood | Mitigation |
|---|---|---|
| A legitimately sparse field fails a source | medium × rare | Only all fields at ≥ 50% fail it; a single field warns. Measured on UAT first |
| A single-field source whose field goes sparse (Sacramento's email moving to forms) fails | low × rare | Intended: one field is all it reads. Revisit by declaring a second field if a source's only field is legitimately sparse |
| A one-item source fails on one miss | low × possible | Same ratio rule as `field_miss`; one item with nothing read is worth a look |
| An LLM outage leaves items without detail content | low × possible | That is the fix: nothing rather than markup, with a warning; the next run retries |
| A new `SelectorFailure` kind breaks a consumer | low × rare | Consumers match on specific kinds; unknown kinds are ignored |
| AGPL / dependency | none | No new dependencies |

## Verified on UAT (2026-12-30)

Representatives synced for california and the six counties with declared detail fields, from this
branch's region-worker. Every job succeeded with no errors, 150 representatives updated, none created.

| Source | Flagged |
|---|---|
| California Senate | `contactInfo.email` empty on 40 of 40 pages: a warning, as predicted; source not failed |
| San Mateo | `bio` empty on 4 of 5 primary pages: a warning. Its bios come from `secondaryDetail`, which also declares `bio` |
| California Assembly, Alameda, Sacramento, Santa Cruz, Solano, Sonoma | nothing |

No `detail_plan_miss`, so no source failed.
