"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import {
  GET_COUNTY_THRESHOLDS,
  type CountyThreshold,
  type CountyThresholdsData,
} from "@/lib/graphql/counties";
import type { RegionShapes } from "@/lib/shapes";
import { useRegionShapesFileState } from "@/lib/shapes/use-shape-file";
import { countyHref } from "@/lib/region/counties";
import { cn } from "@/lib/ui/cn";
import { usePrefersReducedMotion } from "@/lib/hooks";
import { ViewHeading } from "@/components/ui/ViewHeading";
import { ErrorState, LoadingSkeleton } from "@/components/region/ListStates";
import { StatewideMap } from "./StatewideMap";
import { CountyPreviewCard } from "./CountyPreviewCard";
import { CountyDirectory } from "./CountyDirectory";
import { useFreshQuery } from "@/lib/use-fresh-query";
import { SavedCopyNote } from "@/components/region/SavedCopyNote";

/**
 * The way in for a reader with no county yet (#1476, plan phase 1.2): the
 * state's map and every county, by pointer or by keyboard.
 *
 * Desktop puts the map on the left, and the heading, the card and the list
 * on the right; a phone stacks them, heading first. Nothing here needs the
 * map: the list opens every county the map does.
 *
 * The outlines are read in the browser, and the view waits for them, so the
 * map appears with the page at the region's own proportions rather than
 * being inserted into it afterwards (#1111). A failed read gives the page
 * without the map.
 */
export function StatewideView({
  shapes: givenShapes = null,
  after = null,
}: Readonly<{
  /** The county outlines, when a caller already has them; otherwise read here. */
  shapes?: RegionShapes | null;
  /**
   * What follows the view on the page, shown with it: rendered beside a
   * skeleton, it would sit on screen and then be pushed down (#1111).
   */
  after?: React.ReactNode;
}>) {
  const { t } = useTranslation("map");
  const router = useRouter();
  const reducedMotion = usePrefersReducedMotion();
  const [previewFips, setPreviewFips] = useState<string | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);

  const thresholds = useFreshQuery<CountyThresholdsData>(GET_COUNTY_THRESHOLDS);
  const read = useRegionShapesFileState("COUNTY", givenShapes !== null);
  const shapes = givenShapes ?? read.value;
  // The map and the list appear together, once both reads are in, so the
  // page fills in once instead of growing as each arrives (#1111). The
  // heading doesn't wait: it's the page's first paint.
  const ready = !thresholds.loading && (givenShapes !== null || read.settled);
  // Until then, assume the map, so the heading takes its desktop column from
  // the first frame; only a failed read gives the column up.
  const withMap = shapes !== null || !ready;

  const counties = useMemo(
    () => thresholds.data?.countyThresholds ?? [],
    [thresholds.data?.countyThresholds],
  );
  const preview = useMemo(
    () => counties.find((county) => county.fips === previewFips) ?? null,
    [counties, previewFips],
  );

  // A tap that previews instead of opening (a county too small to tap on
  // purpose) has to show its result: on a phone the card is below the map.
  const previewTapped = (fips: string) => {
    setPreviewFips(fips);
    cardRef.current?.scrollIntoView({
      block: "nearest",
      behavior: reducedMotion ? "auto" : "smooth",
    });
  };

  return (
    <>
      <div
        className={cn(
          withMap &&
            "lg:grid lg:grid-cols-2 lg:grid-rows-[auto_1fr] lg:gap-x-10",
        )}
      >
        {/* Heading first in the source on every screen, so it's read first;
          on desktop the grid moves the map to the left. */}
        <div className={cn(withMap && "lg:col-start-2 lg:row-start-1")}>
          <ViewHeading className="font-serif text-3xl text-content">
            {t("statewide.title")}
          </ViewHeading>
          <p className="mt-2 max-w-xl text-content-dim">
            {t("statewide.intro")}
          </p>
          {/* The counties' thresholds are the device's saved copy (#1551). */}
          {thresholds.stale && <SavedCopyNote className="mt-2" />}
        </div>

        {/* Keyed by readiness here and below: the filled-in column is a new
            element, not the loading one moved down the page. */}
        {withMap && (
          <div
            key={ready ? "map" : "map-loading"}
            className="mt-8 lg:col-start-1 lg:row-span-2 lg:row-start-1 lg:mt-0"
          >
            {ready && shapes && (
              <StatewideMap
                shapes={shapes}
                activeFips={previewFips}
                onPreview={setPreviewFips}
                onTapPreview={previewTapped}
                onOpen={(fips) => router.push(countyHref(fips))}
              />
            )}
          </div>
        )}

        <div
          key={ready ? "list" : "list-loading"}
          className={cn(
            "mt-8 space-y-6",
            withMap && "lg:col-start-2 lg:row-start-2 lg:self-start",
          )}
        >
          {ready ? (
            <CountyPanel
              failed={Boolean(thresholds.error)}
              counties={counties}
              preview={preview}
              cardRef={cardRef}
              onPreview={setPreviewFips}
            />
          ) : (
            <LoadingSkeleton count={4} height="h-10" />
          )}
        </div>
      </div>
      {ready && after}
    </>
  );
}

/** The card and the list, or why they aren't here. */
function CountyPanel({
  failed,
  counties,
  preview,
  cardRef,
  onPreview,
}: Readonly<{
  failed: boolean;
  counties: readonly CountyThreshold[];
  preview: CountyThreshold | null;
  cardRef: React.RefObject<HTMLDivElement | null>;
  onPreview: (fips: string) => void;
}>) {
  const { t } = useTranslation("map");
  if (failed) return <ErrorState entity={t("directory.entity")} />;
  // Not a figure, so not a placeholder (plan §3): the page says why the way
  // in it promises is missing rather than ending at the intro.
  if (counties.length === 0) {
    return <p className="text-content-dim">{t("directory.unavailable")}</p>;
  }
  return (
    <>
      <div ref={cardRef} className="scroll-mt-4">
        <CountyPreviewCard county={preview} />
      </div>
      <CountyDirectory counties={counties} onPreview={onPreview} />
    </>
  );
}
