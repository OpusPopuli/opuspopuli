/**
 * The county a reader who has chosen nothing lands on (#1561): the node
 * operator's choice, `NEXT_PUBLIC_DEFAULT_COUNTY_FIPS`, when it names one of
 * the region's counties; otherwise the region's first county by name. The
 * core names no county of its own (#1499).
 */

interface NamedCounty {
  readonly fips: string;
  readonly name: string;
}

/** The operator's choice, inlined at build time; unset is "". */
export const CONFIGURED_DEFAULT_COUNTY =
  process.env.NEXT_PUBLIC_DEFAULT_COUNTY_FIPS ?? "";

/** The landing county's FIPS code, or null while there are no counties. */
export function defaultCountyOf(
  counties: readonly NamedCounty[],
  configured: string = CONFIGURED_DEFAULT_COUNTY,
): string | null {
  if (counties.some((c) => c.fips === configured)) return configured;
  const [first] = [...counties].sort((a, b) => a.name.localeCompare(b.name));
  return first?.fips ?? null;
}
