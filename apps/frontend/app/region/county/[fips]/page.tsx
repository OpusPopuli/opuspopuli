import { CountyView } from "@/components/region/county/CountyView";

/** Any county, for anyone (#1477, Q8): `/region/county/06097`. */
export default async function CountyPage({
  params,
}: Readonly<{ params: Promise<{ fips: string }> }>) {
  const { fips } = await params;
  return (
    <div className="mx-auto max-w-6xl px-8 py-12">
      <CountyView fips={fips} />
    </div>
  );
}
