import { StatewideView } from "@/components/region/statewide/StatewideView";

/**
 * Every county, for any reader (#1477): the statewide map and list, one tap
 * from a county's page ("All counties", Q5). `/region` shows the same view
 * to a reader with no county yet, and sends one with a county to it.
 */
export default function CountiesPage() {
  return (
    <div className="mx-auto max-w-6xl px-8 py-12">
      <StatewideView />
    </div>
  );
}
