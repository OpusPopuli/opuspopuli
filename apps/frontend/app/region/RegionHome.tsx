"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import { useJurisdictions } from "@/components/region/JurisdictionsContext";
import { NoLocationState } from "@/components/region/NoLocationState";
import { VisitorLocationControl } from "@/components/region/LocateForm";
import { ErrorState, LoadingSkeleton } from "@/components/region/ListStates";
import { StatewideView } from "@/components/region/statewide/StatewideView";
import { findByType } from "@/lib/region-stack";
import { countyHref } from "@/lib/region/counties";

/**
 * The region home (#1474). A reader whose county is known goes straight to
 * it (Q5), where "All counties" is one tap away; anyone else starts from the
 * state's map and every county (#1476), with the address lookup below until
 * "Where do you live?" replaces it (#1479).
 *
 * Replaces the three-card "Where you live" stack (#1194): the county view
 * (#1477) now carries the reader's supervisor and state legislators.
 */
export function RegionHome() {
  const { t } = useTranslation("region");
  const router = useRouter();
  const { jurisdictions, loading, error, source } = useJurisdictions();
  const homeFips = findByType(jurisdictions, "COUNTY")?.jurisdiction.fipsCode;

  useEffect(() => {
    // Replace, not push: Back from the county shouldn't land on a page that
    // sends the reader forward again.
    if (homeFips) router.replace(countyHref(homeFips));
  }, [homeFips, router]);

  if (loading || homeFips) {
    return (
      <div className="mx-auto max-w-3xl px-8 py-12">
        <LoadingSkeleton count={3} height="h-20" />
      </div>
    );
  }

  // Signed in, a failed read of the account's districts is an error to
  // show. A visitor's saved location failing to load falls through to the
  // lookup instead, so they're never stuck without a way to set it.
  if (error && source !== "device") {
    return (
      <div className="mx-auto max-w-3xl px-8 py-12">
        <ErrorState entity={t("stack.entity")} />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl px-8 py-12">
      <StatewideView />
      <div className="mt-12 max-w-3xl">
        {jurisdictions.length === 0 ? (
          <NoLocationState framed />
        ) : (
          <VisitorLocationControl />
        )}
      </div>
    </div>
  );
}
