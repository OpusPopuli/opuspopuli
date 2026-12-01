import { permanentRedirect } from "next/navigation";
import { countyPath } from "@/lib/server/county-metadata";

/**
 * The county page's old address (#1477, Q8). `?fips=` moves to
 * `/region/county/[fips]`; with no county named, the region home sends a
 * reader to their own county or the statewide view.
 *
 * next.config.mjs redirects `?fips=` before a render; this covers a request
 * that reaches the page anyway.
 */
export default async function OldCountyPage({
  searchParams,
}: Readonly<{
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}>) {
  const { fips } = await searchParams;
  if (typeof fips === "string" && /^\d{5}$/.test(fips)) {
    permanentRedirect(countyPath(fips));
  }
  permanentRedirect("/region");
}
