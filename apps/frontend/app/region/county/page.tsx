import { fetchCountyShapes } from "@/lib/server/shapes";
import { CountyLayerView } from "./CountyLayerView";

/**
 * The county layer page (#1195). The view is a client component; this
 * server half reads the shape of the county the URL names (#1498), so the
 * drawing is in the page's HTML rather than waiting on the browser.
 */
export default async function CountyLayerPage({
  searchParams,
}: Readonly<{
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}>) {
  const { fips } = await searchParams;
  const initialShapes = await fetchCountyShapes(
    typeof fips === "string" ? fips : undefined,
  );
  return <CountyLayerView initialShapes={initialShapes} />;
}
