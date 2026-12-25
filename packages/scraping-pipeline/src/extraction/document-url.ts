/**
 * Resolving a URL attribute the way the page that carries it means it.
 *
 * Shared by the listing extractor, which honours `<base href>` only, and the
 * detail crawler, which also resolves against the page's own URL (#1632).
 */

import type { CheerioAPI } from "cheerio";

/** Attributes whose value is a URL, and so is affected by `<base href>`. */
export const URL_BEARING_ATTRIBUTES = new Set(["href", "src"]);

/** Already absolute, protocol-relative, or a non-fetchable scheme. */
const ABSOLUTE_OR_SCHEME = /^(?:[a-z][a-z0-9+.\-]*:|\/\/)/i;

/** Carries a scheme of its own (https:, mailto:, javascript:…). */
const HAS_SCHEME = /^[a-z][a-z0-9+.\-]*:/i;

/**
 * Honour the document's own `<base href>` when reading a URL attribute.
 *
 * A relative href means whatever the page says it means, and a page is
 * entitled to say so with `<base>`. Without this, an href is carried out of
 * extraction as a bare relative string and resolved much later against the
 * SOURCE PAGE's url — which is the wrong base whenever `<base>` disagrees, and
 * produces a confident 404 rather than an error.
 *
 * Sonoma County's registrar does exactly this: every ballot-measure voter
 * guide is linked as `Main%20County%20Site/…/SoCo_…_MeasH_…_EN.pdf` under
 * `<base href="https://sonomacounty.gov/" />`. Resolved against the page it
 * appears on, that becomes
 * `…/registrar-of-voters/elections/Main%20County%20Site/…` — a path that has
 * never existed.
 *
 * Deliberately narrow, so nothing that works today can change:
 *
 * - only `href` and `src`, the attributes a base tag actually governs;
 * - only when the document declares a `<base href>`. With no base tag the
 *   value is returned untouched and resolved downstream exactly as before.
 *   Verified against the two live California propositions sources
 *   (oag.ca.gov, sos.ca.gov) — neither declares one;
 * - never a fragment, and never something already absolute, protocol-relative
 *   or carrying a scheme such as `mailto:`.
 */
export function resolveAgainstBaseHref(
  value: string,
  attribute: string,
  $: CheerioAPI,
): string {
  if (!URL_BEARING_ATTRIBUTES.has(attribute.toLowerCase())) return value;
  if (value.startsWith("#") || ABSOLUTE_OR_SCHEME.test(value)) return value;

  const base = $("base[href]").first().attr("href");
  if (!base) return value;

  try {
    return new URL(value, base).href;
  } catch {
    // A malformed base is the page's problem, not a reason to lose the href.
    return value;
  }
}

/**
 * Resolve a URL attribute read off a page into an absolute URL (#1632): the
 * page's `<base href>` when it declares one, otherwise the page's own URL,
 * as a browser would.
 *
 * For the detail crawler, whose fields have no `url_resolve` transform and are
 * stored as read: a portrait set as `/portals/0/…/Cummings.jpg` was stored
 * relative, so the photo resolved against our site and showed broken.
 *
 * Text-valued attributes, fragments and values with a scheme of their own
 * (`https:`, `mailto:`, `tel:`, `javascript:`) are returned unchanged. A
 * protocol-relative `//host/x` takes the page's scheme.
 */
export function resolveDocumentUrl(
  value: string,
  attribute: string,
  $: CheerioAPI,
  pageUrl: string | undefined,
): string {
  if (!URL_BEARING_ATTRIBUTES.has(attribute.toLowerCase())) return value;
  const trimmed = value.trim();
  if (trimmed === "" || trimmed.startsWith("#") || HAS_SCHEME.test(trimmed)) {
    return value;
  }

  try {
    const page = pageUrl ? new URL(pageUrl) : undefined;
    const declared = $("base[href]").first().attr("href");
    const base = declared ? new URL(declared, page) : page;
    return base ? new URL(trimmed, base).href : value;
  } catch {
    // A malformed base or page URL is no reason to lose what the page said.
    return value;
  }
}
