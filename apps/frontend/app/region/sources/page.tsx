import { DataSourcesIndexView } from "@/components/region/sources/SourcesViews";

/**
 * Every source, statewide and for each county this node covers (#1600).
 * Linked from each county's page, How it works and /transparency.
 */
export default function DataSourcesPage() {
  return (
    <div className="mx-auto max-w-4xl px-8 py-12">
      <DataSourcesIndexView />
    </div>
  );
}
