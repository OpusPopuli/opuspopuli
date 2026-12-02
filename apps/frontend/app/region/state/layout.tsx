import type { Metadata } from "next";
import { edgeQuery } from "@/lib/server/edge-read";

const TTL_SECONDS = 6 * 3_600;

/**
 * The state view's title and canonical address (#1478): named by the region
 * this node serves, read through the edge like the other civic pages. A
 * failed read gets a generic title.
 */
export async function generateMetadata(): Promise<Metadata> {
  const data = await edgeQuery<{ regionInfo: { name: string } | null }>(
    "query StateMeta { regionInfo { name } }",
    undefined,
    { ttl: TTL_SECONDS },
  );
  const name = data?.regionInfo?.name;
  return {
    title: name ? `${name}: state government` : "State government",
    alternates: { canonical: "/region/state" },
  };
}

export default function StateLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return children;
}
