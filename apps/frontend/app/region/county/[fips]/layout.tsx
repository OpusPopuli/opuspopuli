import type { Metadata } from "next";
import { countyMetadata } from "@/lib/server/county-metadata";

/**
 * Server-side metadata for a county's page (#1477, the #1456 pattern): what
 * a search result or a shared link shows. The page itself is client-side.
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ fips: string }>;
}): Promise<Metadata> {
  const { fips } = await params;
  return countyMetadata(fips);
}

export default function CountyLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return children;
}
