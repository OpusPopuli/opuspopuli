/**
 * Declared detail-field misses, counted across one run (#1642).
 *
 * A declared `detailFields` selector that matches nothing used to record
 * nothing — only a selector that threw did — so a county site redesign
 * stopped every bio updating while the run looked healthy. The list
 * extractor's `field_miss` already reports a selector that misses on half
 * its items; this is the same measure for detail pages.
 */
import type {
  SelectorFailure,
  StructuredFieldConfig,
} from "@opuspopuli/common";

/** A field missing on at least this share of pages has drifted, as for `field_miss`. */
export const DETAIL_MISS_RATIO = 0.5;

export interface DetailMissTally {
  /** Detail pages fetched and read with the declared plan. */
  attempted: number;
  /** Per declared field, the pages it came back empty on. */
  misses: Map<string, number>;
}

export function newDetailMissTally(): DetailMissTally {
  return { attempted: 0, misses: new Map() };
}

/** Absent, blank, or an empty list: the selector found nothing to give. */
function isEmpty(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (Array.isArray(value)) return value.length === 0;
  return String(value).trim() === "";
}

/** Count one page read with the declared plan. */
export function tallyDetailPage(
  tally: DetailMissTally,
  plan: Record<string, string | StructuredFieldConfig>,
  content: Record<string, unknown>,
): void {
  tally.attempted++;
  for (const field of Object.keys(plan)) {
    if (isEmpty(content[field])) {
      tally.misses.set(field, (tally.misses.get(field) ?? 0) + 1);
    }
  }
}

function selectorOf(config: string | StructuredFieldConfig): string {
  return typeof config === "string" ? config : (config.selector ?? "");
}

/**
 * One `detail_field_miss` per declared field empty on at least half the
 * pages, and a `detail_plan_miss` when every declared field is.
 *
 * A single field is a warning: the Senate declares an email selector and no
 * senator's page carries a mailto link, so a field can be legitimately
 * absent. Every field at once is what a redesign looks like, and that one
 * fails the source (`DeclarativeRegionPlugin`).
 */
export function detailMissFailures(
  tally: DetailMissTally,
  plan: Record<string, string | StructuredFieldConfig>,
): SelectorFailure[] {
  const fields = Object.keys(plan);
  if (tally.attempted === 0 || fields.length === 0) return [];

  const failures: SelectorFailure[] = [];
  for (const field of fields) {
    const misses = tally.misses.get(field) ?? 0;
    const missRatio = misses / tally.attempted;
    if (missRatio < DETAIL_MISS_RATIO) continue;
    const selector = selectorOf(plan[field]);
    failures.push({
      kind: "detail_field_miss",
      field,
      selector,
      missRatio,
      message:
        `Detail field "${field}" was empty on ${Math.round(missRatio * 100)}% ` +
        `of detail pages (${misses}/${tally.attempted}): "${selector}"`,
    });
  }

  if (failures.length === fields.length) {
    const missRatio = Math.min(...failures.map((f) => f.missRatio ?? 1));
    failures.push({
      kind: "detail_plan_miss",
      missRatio,
      message:
        `Every declared detail field (${fields.join(", ")}) was empty on at ` +
        `least ${Math.round(missRatio * 100)}% of ${tally.attempted} detail ` +
        "pages — the site's detail pages have probably changed",
    });
  }
  return failures;
}
