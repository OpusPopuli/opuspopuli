import { CountyView } from "@/components/region/county/CountyView";

/**
 * Any county, for anyone (#1477, Q8): `/region/county/06097`.
 *
 * A code that isn't a county renders the view's "not found", kept out of the
 * index by the layout's metadata. Not a 404 status: the region layout
 * streams its pages inside a Suspense boundary, so by the time a page could
 * call notFound() the response has begun with 200.
 */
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
