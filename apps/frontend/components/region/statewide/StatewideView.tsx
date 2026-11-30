"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@apollo/client/react";
import { useTranslation } from "react-i18next";
import {
  GET_COUNTY_THRESHOLDS,
  type CountyThresholdsData,
} from "@/lib/graphql/counties";
import type { RegionShapes } from "@/lib/shapes";
import { useRegionShapesFile } from "@/lib/shapes/use-shape-file";
import { countyHref } from "@/lib/region/counties";
import { ViewHeading } from "@/components/ui/ViewHeading";
import { ErrorState, LoadingSkeleton } from "@/components/region/ListStates";
import { StatewideMap } from "./StatewideMap";
import { CountyPreviewCard } from "./CountyPreviewCard";
import { CountyDirectory } from "./CountyDirectory";

/**
 * The way in for a reader with no county yet (#1476, plan phase 1.2): the
 * state's map and every county, by pointer or by keyboard.
 *
 * Desktop puts the map on the left, and the heading, the card and the list
 * on the right; a phone stacks them, heading first. Nothing here needs the
 * map: the list opens every county the map does.
 */
export function StatewideView({
  shapes: serverShapes = null,
}: Readonly<{
  /** The county outlines, read on the server (app/region/page.tsx). */
  shapes?: RegionShapes | null;
}>) {
  const { t } = useTranslation("map");
  const router = useRouter();
  const [previewFips, setPreviewFips] = useState<string | null>(null);

  const { data, loading, error } = useQuery<CountyThresholdsData>(
    GET_COUNTY_THRESHOLDS,
  );
  // Read again in the browser only when the server's read failed.
  const browserShapes = useRegionShapesFile("COUNTY", serverShapes !== null);
  const shapes = serverShapes ?? browserShapes;

  const counties = useMemo(
    () => data?.countyThresholds ?? [],
    [data?.countyThresholds],
  );
  const preview = useMemo(
    () => counties.find((county) => county.fips === previewFips) ?? null,
    [counties, previewFips],
  );

  const open = (fips: string) => router.push(countyHref(fips));

  return (
    <div className="lg:grid lg:grid-cols-2 lg:grid-rows-[auto_1fr] lg:gap-x-10">
      {/* Heading first in the source on every screen, so it's read first;
          on desktop the grid moves the map to the left. */}
      <div className="lg:col-start-2 lg:row-start-1">
        <ViewHeading className="font-serif text-3xl text-content">
          {t("statewide.title")}
        </ViewHeading>
        <p className="mt-2 max-w-xl text-content-dim">{t("statewide.intro")}</p>
      </div>

      {shapes && (
        <div className="mt-8 lg:col-start-1 lg:row-span-2 lg:row-start-1 lg:mt-0">
          <StatewideMap
            shapes={shapes}
            activeFips={previewFips}
            onPreview={setPreviewFips}
            onOpen={open}
          />
        </div>
      )}

      <div className="mt-8 space-y-6 lg:col-start-2 lg:row-start-2 lg:self-start">
        {loading && <LoadingSkeleton count={4} height="h-10" />}
        {!loading && error && <ErrorState entity={t("directory.entity")} />}
        {!loading && !error && counties.length > 0 && (
          <>
            <CountyPreviewCard county={preview} />
            <CountyDirectory counties={counties} onPreview={setPreviewFips} />
          </>
        )}
      </div>
    </div>
  );
}
