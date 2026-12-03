import type { Metadata } from "next";
import { edgeQuery } from "./edge-read";
import { fetchCountyCardUrl } from "./shapes";

/**
 * Server metadata for a county's page (#1477): the title and description a
 * search result or a shared link shows, read through the edge like the other
 * civic pages (lib/server/civic-metadata). Public figures only.
 */

const METADATA_TTL_SECONDS = 6 * 3_600;
const COUNTY_FIPS = /^\d{5}$/;

const QUERY =
  "query CountyMeta { countyThresholds { fips name population populationSource signaturesRequired } }";

interface CountyMetaRow {
  fips: string;
  name: string;
  population: number | null;
  populationSource?: string | null;
  signaturesRequired: number;
}

export function countyPath(fips: string): string {
  return `/region/county/${encodeURIComponent(fips)}`;
}

/**
 * One line a reader can act on: what it takes to put a measure to the
 * county. Only figures the page itself shows with a source (plan §3): the
 * population appears only with its own.
 */
export function describeCounty(row: CountyMetaRow): string {
  const nf = new Intl.NumberFormat("en-US");
  const people =
    row.population === null || !row.populationSource
      ? ""
      : ` A county of ${nf.format(row.population)} people.`;
  return (
    `${nf.format(row.signaturesRequired)} signatures put a measure on the ` +
    `${row.name} ballot.${people}`
  );
}

/** The share card's size, as the region service draws it (#1113). */
const CARD_WIDTH = 1200;
const CARD_HEIGHT = 630;

/** The root layout's preview image, for a county with no card yet. */
const SITE_IMAGE = {
  url: "/social/og-image.png",
  width: 1200,
  height: 630,
  alt: "Opus Populi - Civic Engagement Platform",
};

export async function countyMetadata(
  fips: string,
  query: typeof edgeQuery = edgeQuery,
  cardUrl: (fips: string) => Promise<string | null> = fetchCountyCardUrl,
): Promise<Metadata> {
  const canonical = countyPath(fips);
  const fallback: Metadata = { title: "County", alternates: { canonical } };

  // Not a county code: the page says so, so keep it out of the index without
  // spending a gateway read on it.
  if (!COUNTY_FIPS.test(fips)) {
    return { ...fallback, robots: { index: false, follow: true } };
  }

  // Together: both are edge reads, and the card is only a picture of the
  // figures the query returns, so neither waits on the other.
  const [data, card] = await Promise.all([
    query<{ countyThresholds: CountyMetaRow[] }>(QUERY, undefined, {
      ttl: METADATA_TTL_SECONDS,
    }),
    cardUrl(fips),
  ]);
  // A failed read is transient: generic metadata, still indexable.
  if (!data) return fallback;

  const row = (data.countyThresholds ?? []).find((c) => c.fips === fips);
  // A well-formed code no county has: the page renders "not found".
  if (!row) return { ...fallback, robots: { index: false, follow: true } };

  const description = describeCounty(row);
  // The card is versioned by its figures: a changed threshold is a new
  // URL, so a preview can't keep showing the old number (#1113). Without
  // one, the site's own image, which a page's openGraph and twitter would
  // otherwise drop: Next replaces the layout's blocks, it doesn't merge them.
  const image = card
    ? { url: card, width: CARD_WIDTH, height: CARD_HEIGHT, alt: description }
    : SITE_IMAGE;
  return {
    title: row.name,
    description,
    alternates: { canonical },
    openGraph: {
      title: row.name,
      description,
      url: canonical,
      images: [image],
    },
    twitter: {
      card: "summary_large_image",
      title: row.name,
      description,
      images: [image.url],
    },
  };
}
