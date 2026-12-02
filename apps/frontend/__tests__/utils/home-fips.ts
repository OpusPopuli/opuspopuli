/**
 * The home county a test's mocked jurisdictions name (#1479), as
 * `JurisdictionsProvider` derives `homeFips` from them. For mocks of
 * `useJurisdictions`, so a test sets the districts and gets the county.
 */
export function homeFipsOf(rows: readonly unknown[]): string | null {
  const county = (
    rows as { jurisdiction: { type: string; fipsCode?: string } }[]
  ).find((j) => j.jurisdiction.type === "COUNTY");
  return county?.jurisdiction.fipsCode ?? null;
}
