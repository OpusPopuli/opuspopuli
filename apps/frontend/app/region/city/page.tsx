import type { Metadata } from "next";
import { CityView } from "@/components/region/CityView";

export const metadata: Metadata = {
  title: "City & town",
  robots: { index: false, follow: true },
};

/** City & town (#1478): "Coming later", the one exception to R4 (Q13). */
export default function CityPage() {
  return (
    <div className="mx-auto max-w-3xl px-8 py-12">
      <CityView />
    </div>
  );
}
