import type { Metadata } from "next";
import { countyMetadata, countyPath } from "@/lib/server/county-metadata";
import { CountySourcesView } from "@/components/region/sources/SourcesViews";

/**
 * Where a county's data comes from, when we last read it, and what we can't
 * read and why (#1600): `/region/county/06055/sources`.
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ fips: string }>;
}): Promise<Metadata> {
  const { fips } = await params;
  // The county's own metadata, for its name and whether to index it; no
  // share card, which pictures the county page's figures.
  const county = await countyMetadata(fips, undefined, async () => null);
  const name = typeof county.title === "string" ? county.title : "County";
  return {
    title: `${name}: data sources`,
    description: `Who publishes ${name}'s data on Opus Populi, when it was last checked and read, and what can't be read yet, and why.`,
    alternates: { canonical: `${countyPath(fips)}/sources` },
    ...(county.robots ? { robots: county.robots } : {}),
  };
}

export default async function CountySourcesPage({
  params,
}: Readonly<{ params: Promise<{ fips: string }> }>) {
  const { fips } = await params;
  return (
    <div className="mx-auto max-w-4xl px-8 py-12">
      <CountySourcesView fips={fips} />
    </div>
  );
}
