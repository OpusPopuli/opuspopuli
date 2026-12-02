import type { Metadata } from "next";
import { WhereFlow } from "@/components/region/WhereFlow";

export const metadata: Metadata = {
  title: "Where do you live?",
  // A tool, not a page of the record: nothing here for a search engine.
  robots: { index: false, follow: true },
};

/** "Where do you live?" (#1479): county, then optionally districts. */
export default function WherePage() {
  return (
    <div className="mx-auto max-w-3xl px-8 py-12">
      <WhereFlow />
    </div>
  );
}
