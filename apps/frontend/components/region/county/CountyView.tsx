"use client";

import Link from "next/link";
import { useMemo } from "react";
import { useQuery } from "@apollo/client/react";
import { useTranslation } from "react-i18next";
import {
  GET_COUNTY_THRESHOLDS,
  GET_COUNTY_VIEW,
  type CountyThresholdsData,
  type CountyViewData,
} from "@/lib/graphql/counties";
import { isCountyFips } from "@/lib/shapes";
import { useCountyShapesFile } from "@/lib/shapes/use-shape-file";
import { findByType } from "@/lib/region-stack";
import {
  boardInAct,
  countySections,
  type CountyFacts,
  type CountySection,
} from "@/lib/region/county-sections";
import { cn } from "@/lib/ui/cn";
import { useCountySupervisors } from "@/lib/hooks/useCountySupervisors";
import { useStateLegislators } from "@/lib/hooks/useStateLegislators";
import { useJurisdictions } from "@/components/region/JurisdictionsContext";
import { ViewHeading } from "@/components/ui/ViewHeading";
import { CountyShape } from "@/components/map/CountyShape";
import { LoadingSkeleton } from "@/components/region/ListStates";
import { VisitorLocationControl } from "@/components/region/LocateForm";
import { useCountyLabel } from "@/components/region/statewide/useCountyLabel";
import {
  ActBand,
  ActLine,
  BoardSection,
  LeverageSection,
} from "./CountySections";

/**
 * Where each section sits (§2.8). Below 1000px one column in reading order;
 * above it, the shape in the centre column (first in the source, so read
 * first), leverage on the left, the board on the right, and your county's
 * Act band across the top.
 */
const PLACE: Record<CountySection, string> = {
  act: "min-[1000px]:col-span-3 min-[1000px]:row-start-1",
  actLine: "min-[1000px]:col-span-3 min-[1000px]:row-start-1",
  shape: "min-[1000px]:col-start-2 min-[1000px]:row-start-2",
  leverage: "min-[1000px]:col-start-1 min-[1000px]:row-start-2",
  board: "min-[1000px]:col-start-3 min-[1000px]:row-start-2",
};

/** Static, so Tailwind sees every class it must generate. */
const ORDER = ["order-1", "order-2", "order-3", "order-4", "order-5"];

/** The shape first in the source on wide screens; reading order otherwise. */
function sourceOrder(sections: CountySection[]): CountySection[] {
  return [...sections].sort(
    (a, b) => Number(b === "shape") - Number(a === "shape"),
  );
}

/**
 * Any county, for anyone (#1477). In the reader's own county, what they can
 * act on comes first (R3); another county leads with its shape, board and
 * leverage. A section without sourced data isn't rendered (§3).
 */
export function CountyView({ fips }: Readonly<{ fips: string }>) {
  const { t } = useTranslation("map");
  const label = useCountyLabel();
  const valid = isCountyFips(fips);

  const thresholds = useQuery<CountyThresholdsData>(GET_COUNTY_THRESHOLDS, {
    skip: !valid,
  });
  const view = useQuery<CountyViewData>(GET_COUNTY_VIEW, {
    variables: { fips },
    skip: !valid,
  });
  const shapes = useCountyShapesFile(fips, !valid);

  const { jurisdictions, loading: placeLoading } = useJurisdictions();
  const homeFips = findByType(jurisdictions, "COUNTY")?.jurisdiction.fipsCode;
  const isHome = homeFips === fips;
  const supervisors = useCountySupervisors({ skip: !isHome });
  const legislators = useStateLegislators(isHome ? jurisdictions : []);

  const county = useMemo(
    () =>
      thresholds.data?.countyThresholds.find((c) => c.fips === fips) ?? null,
    [thresholds.data, fips],
  );

  if (!valid || (!thresholds.loading && !county && !thresholds.error)) {
    return <CountyNotFound />;
  }
  if (thresholds.loading || view.loading || placeLoading || !county) {
    return <LoadingSkeleton count={4} height="h-20" />;
  }

  const board = view.data?.countyBoard;
  const meeting = view.data?.upcomingMeetings[0] ?? null;
  // Your own seat only where district lines place you in one (§2.9).
  const ownSeat =
    isHome && board?.districtLinesLoaded && supervisors.length === 1
      ? supervisors[0]
      : null;

  const facts: CountyFacts = {
    isHome,
    hasThreshold: true,
    hasShape: shapes !== null,
    boardLoaded: Boolean(board?.loaded),
    hasNextMeeting: meeting !== null,
    hasOwnSeat: ownSeat !== null,
    hasLegislators: legislators.length > 0,
  };
  const sections = countySections(facts);
  const name = label(county.name);

  const render: Record<CountySection, () => React.ReactNode> = {
    act: () => (
      <ActBand
        meeting={meeting}
        ownSeat={ownSeat}
        board={boardInAct(facts) ? (board?.members ?? null) : null}
        legislators={legislators}
      />
    ),
    actLine: () => (meeting ? <ActLine meeting={meeting} /> : null),
    shape: () => (shapes ? <CountyShape shapes={shapes} /> : null),
    leverage: () => (
      <LeverageSection county={county} seatCount={board?.seatCount ?? 0} />
    ),
    board: () =>
      board ? (
        <BoardSection members={board.members} seatCount={board.seatCount} />
      ) : null,
  };

  return (
    <article>
      <header>
        <ViewHeading className="font-serif text-3xl text-content">
          {name}
        </ViewHeading>
        <p className="mt-1 text-sm">
          <Link
            href="/region/counties"
            className="underline underline-offset-2"
          >
            {t("countyView.allCounties")}
          </Link>
        </p>
      </header>
      <div
        className="mt-8 flex flex-col gap-8 min-[1000px]:grid min-[1000px]:grid-cols-3 min-[1000px]:gap-10"
        data-testid="county-sections"
      >
        {sourceOrder(sections).map((section) => (
          <div
            key={section}
            data-section={section}
            className={cn(
              PLACE[section],
              // Reading order below 1000px, whatever the source order.
              ORDER[sections.indexOf(section)],
              "min-[1000px]:order-none",
            )}
          >
            {render[section]()}
          </div>
        ))}
      </div>
      {/* Change or clear a visitor's saved location, from their own county,
          until "Where do you live?" gives it a home in the header (#1479).
          It renders nothing for a signed-in reader. */}
      {isHome && <VisitorLocationControl />}
    </article>
  );
}

function CountyNotFound() {
  const { t } = useTranslation("map");
  return (
    <div>
      <ViewHeading className="font-serif text-3xl text-content">
        {t("countyView.notFound.title")}
      </ViewHeading>
      <p className="mt-3 text-content-dim">{t("countyView.notFound.body")}</p>
      <p className="mt-4">
        <Link href="/region/counties" className="underline underline-offset-2">
          {t("countyView.allCounties")}
        </Link>
      </p>
    </div>
  );
}
