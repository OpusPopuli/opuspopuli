import { fetchRegionCountyShapes } from "@/lib/server/shapes";
import { RegionHome } from "./RegionHome";

/**
 * The region home. The view is a client component; this server half reads
 * the county outlines (#1498), so a reader with no county yet gets the
 * statewide map in the page's HTML (#1476) rather than after a round trip.
 */
export default async function RegionPage() {
  const shapes = await fetchRegionCountyShapes();
  return <RegionHome shapes={shapes} />;
}
