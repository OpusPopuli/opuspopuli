import type { Metadata } from "next";

/** The site's name, after every page's own title. */
export const BRAND = "Opus Populi";

/** How a page's title is followed by the brand. */
export const TITLE_TEMPLATE = `%s | ${BRAND}`;

/**
 * A title for a layout with pages beneath it.
 *
 * A plain string title on a layout ends the root's template for everything
 * below it, so `/region/bills/<id>` would read "SB 1029: …" without the
 * brand. This names the section itself in full and hands the template on.
 */
export function sectionTitle(title: string): NonNullable<Metadata["title"]> {
  return { absolute: `${title} | ${BRAND}`, template: TITLE_TEMPLATE };
}
