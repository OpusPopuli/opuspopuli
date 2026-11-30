/**
 * Small, pure helpers for the county navigation (#1474).
 */

/**
 * Where a county's page lives. One place, so moving the page (#1477 settles
 * `/region/county/[fips]`, with a redirect from `?fips=`) is a one-line
 * change rather than a hunt through every link.
 */
export function countyHref(fips: string): string {
  return `/region/county?fips=${encodeURIComponent(fips)}`;
}

/** Case- and accent-insensitive, so "san jose" finds "San José". */
export function foldForSearch(value: string): string {
  return (
    value
      .normalize("NFD")
      // Combining marks, which NFD splits off the letters they accent.
      .replaceAll(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .trim()
  );
}

/**
 * The counties whose name contains `query`, in the order given. An empty
 * query matches everything.
 */
export function filterByName<T extends { readonly name: string }>(
  items: readonly T[],
  query: string,
): T[] {
  const needle = foldForSearch(query);
  if (needle === "") return [...items];
  return items.filter((item) => foldForSearch(item.name).includes(needle));
}

/** Alphabetical, in the reader's language. */
export function byName<T extends { readonly name: string }>(
  items: readonly T[],
  locale: string,
): T[] {
  const collator = new Intl.Collator(locale, { sensitivity: "base" });
  return [...items].sort((a, b) => collator.compare(a.name, b.name));
}

const COUNTY_SUFFIX = " County";

/**
 * A county's name as the page shows it. The record carries the English
 * proper name ("Alpine County"); the place name is never translated, but the
 * word around it is a pattern: "Condado de Alpine" (plan §6, phase 1.7). A
 * name without the suffix is shown as it is.
 */
export function countyLabel(
  name: string,
  pattern: (base: string) => string,
): string {
  if (!name.endsWith(COUNTY_SUFFIX)) return name;
  return pattern(name.slice(0, -COUNTY_SUFFIX.length));
}
