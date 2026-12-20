"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@apollo/client/react";
import { useTranslation } from "react-i18next";
import {
  GET_COUNTY_ACTIVITY,
  GET_NEXT_MEETING,
  GET_COUNTY_STATISTICS,
  GET_COUNTY_THRESHOLDS,
  GET_COUNTY_VIEW,
  GET_NEXT_ELECTION,
  GET_STATE_LEGISLATURE,
  type NextElectionData,
  type StateLegislatureData,
  type CountyActivityData,
  type NextMeetingData,
  type CountyStatisticsData,
  type CountyThresholdsData,
  type CountyViewData,
} from "@/lib/graphql/counties";
import {
  activitySince,
  civicActivityOf,
  listOf,
} from "@/lib/region/county-figures";
import { isCountyFips } from "@/lib/shapes";
import { findByType } from "@/lib/region-stack";
import { useFreshQuery } from "@/lib/use-fresh-query";
import { countyHref } from "@/lib/region/counties";
import { useCountyShapesFileState } from "@/lib/shapes/use-shape-file";
import {
  boardInAct,
  countySections,
  type CountyFacts,
  type CountySection,
} from "@/lib/region/county-sections";
import { useCountySupervisorsStatus } from "@/lib/hooks/useCountySupervisors";
import {
  GET_COUNTY_DATA_SOURCES,
  sourcesOf,
  type CountyDataSourcesData,
} from "@/lib/graphql/data-sources";
import { CountySourcesSection } from "@/components/region/sources/DataSources";
import { useStateLegislatorsStatus } from "@/lib/hooks/useStateLegislators";
import { useJurisdictions } from "@/components/region/JurisdictionsContext";
import { ViewHeading } from "@/components/ui/ViewHeading";
import { Button } from "@/components/ui/Button";
import { LevelNav } from "@/components/region/LevelNav";
import { CountyShape } from "@/components/map/CountyShape";
import { ErrorState, LoadingSkeleton } from "@/components/region/ListStates";
import { useCountyLabel } from "@/components/region/statewide/useCountyLabel";
import { ActBand, BoardSection } from "./CountySections";
import { VoiceSection } from "./VoiceSection";
import { voiceOf } from "@/lib/region/county-voice";
import { Decisions } from "./Decisions";
import { EveryFigure } from "./EveryFigure";

/**
 * Where each section sits on a wide screen (§2.8): the Act band across the
 * top, then how far your voice carries on the left, the shape in the
 * centre, the board on the right. The document itself is in reading order, the order a phone shows
 * and a screen reader or the Tab key follows (WCAG 1.3.2, 2.4.3); the grid
 * only places it. With no Act row, the columns take the first row, so no
 * empty row sits above them.
 */
function placement(section: CountySection, hasTopRow: boolean): string {
  const row = hasTopRow
    ? "min-[1000px]:row-start-2"
    : "min-[1000px]:row-start-1";
  switch (section) {
    case "act":
      return "min-[1000px]:col-span-3 min-[1000px]:row-start-1";
    case "voice":
      return `min-[1000px]:col-start-1 ${row}`;
    case "shape":
      return `min-[1000px]:col-start-2 ${row}`;
    case "board":
      return `min-[1000px]:col-start-3 ${row}`;
    case "decisions":
      // Full width, below the columns.
      return hasTopRow
        ? "min-[1000px]:col-span-3 min-[1000px]:row-start-3"
        : "min-[1000px]:col-span-3 min-[1000px]:row-start-2";
    case "figures":
      // Full width, below the decisions.
      return hasTopRow
        ? "min-[1000px]:col-span-3 min-[1000px]:row-start-4"
        : "min-[1000px]:col-span-3 min-[1000px]:row-start-3";
    case "sources":
      // Full width, last.
      return hasTopRow
        ? "min-[1000px]:col-span-3 min-[1000px]:row-start-5"
        : "min-[1000px]:col-span-3 min-[1000px]:row-start-4";
  }
}

/**
 * Any county, for anyone (#1477). In the reader's own county, what they can
 * act on comes first (R3); another county leads with its shape, board and
 * how far your voice carries. A section without sourced data isn't
 * rendered (§3).
 */
export function CountyView({ fips }: Readonly<{ fips: string }>) {
  const { t } = useTranslation("map");
  const label = useCountyLabel();
  const valid = isCountyFips(fips);

  // Thresholds move with each certified election, the board with each new
  // member, and the figures with each year's sync: checked with the network
  // on every visit, keeping what the device holds when that fails (#1551).
  const thresholds = useFreshQuery<CountyThresholdsData>(
    GET_COUNTY_THRESHOLDS,
    { skip: !valid },
  );
  const view = useFreshQuery<CountyViewData>(GET_COUNTY_VIEW, {
    variables: { fips },
    skip: !valid,
  });
  // How many districts the state's chambers have, from its drawn map: moves
  // only when the lines are redrawn. Its own read; without it, the voice
  // section gives the board's share alone.
  const legislature = useFreshQuery<StateLegislatureData>(
    GET_STATE_LEGISLATURE,
    { variables: { fips }, skip: !valid },
  );
  // Its own read, so a failure here can't take the board and meetings with it.
  const stats = useFreshQuery<CountyStatisticsData>(GET_COUNTY_STATISTICS, {
    variables: { fips },
    skip: !valid,
  });
  // The next meeting: always from the network, as the election is. "Next"
  // moves with the date and its comment instructions change each meeting,
  // and the cache is persisted, so a cached answer could show a past one.
  const nextMeeting = useQuery<NextMeetingData>(GET_NEXT_MEETING, {
    variables: { fips },
    skip: !valid,
    fetchPolicy: "network-only",
  });
  // Meetings and measures: their own read, failing in their own theme.
  const activityRead = useQuery<CountyActivityData>(GET_COUNTY_ACTIVITY, {
    variables: { fips, since: activitySince() },
    skip: !valid,
  });
  // Where each kind of data comes from (#1600): its own read, so a failure
  // here takes nothing else with it, and is said at the foot.
  const sourcesRead = useFreshQuery<CountyDataSourcesData>(
    GET_COUNTY_DATA_SOURCES,
    { variables: { fips }, skip: !valid },
  );
  const shapeRead = useCountyShapesFileState(fips, !valid);
  const shapes = shapeRead.value;

  const { jurisdictions, homeFips, loading: placeLoading } = useJurisdictions();
  const isHome = homeFips === fips;
  // The next election: its date is the seats decision's "when" for anyone
  // (#1553); its deadlines are only your own county's Act band (Q10).
  // Always from the network: "next" moves with the date, and the cache is
  // persisted, so a cached answer could show a past election as next.
  const nextElection = useQuery<NextElectionData>(GET_NEXT_ELECTION, {
    variables: { fips },
    skip: !valid,
    fetchPolicy: "network-only",
  });
  const seat = useCountySupervisorsStatus({ skip: !isHome });
  const reps = useStateLegislatorsStatus(isHome ? jurisdictions : []);
  const supervisors = seat.supervisors;
  const legislators = reps.legislators;
  useFollowHomeCounty(fips, homeFips);

  const county = useMemo(
    () =>
      thresholds.data?.countyThresholds.find((c) => c.fips === fips) ?? null,
    [thresholds.data, fips],
  );

  if (!valid || (!thresholds.loading && !county && !thresholds.error)) {
    return <CountyNotFound />;
  }
  // The county's own record couldn't be read: say so, rather than wait on
  // a skeleton that will never resolve.
  // Or its board and meetings couldn't be: also an error, not a county that
  // seems to have no board (§3 hides what has no source, so a failed read
  // would otherwise look like a real absence).
  if ((thresholds.error && !county) || view.error) {
    return <ErrorState entity={t("countyView.entity")} />;
  }
  // Wait for the reader's own seat and legislators too, so the page doesn't
  // render "your board" and then narrow it to one seat a moment later. And
  // for the county's outline, whatever its proportions, so the shape isn't
  // inserted into a page that has already drawn (#1111).
  const waiting =
    !shapeRead.settled ||
    thresholds.loading ||
    view.loading ||
    nextMeeting.loading ||
    stats.loading ||
    legislature.loading ||
    activityRead.loading ||
    nextElection.loading ||
    sourcesRead.loading ||
    placeLoading ||
    seat.loading ||
    reps.loading;
  if (waiting || !county) {
    return <LoadingSkeleton count={4} height="h-20" />;
  }

  const board = view.data?.countyBoard;
  const meeting = nextMeeting.data?.upcomingMeetings[0] ?? null;
  // A failed read is said where the meeting would be, not shown as none.
  const meetingFailed = Boolean(nextMeeting.error);
  const electionFailed = isHome && Boolean(nextElection.error);
  const upcoming = nextElection.data?.nextElection ?? null;
  const election = isHome ? upcoming : null;
  // Your own seat only where district lines place you in one (§2.9). The
  // seat lookup returns the whole board when it can't place you, so one row
  // means "yours" only on a board with more than one seat.
  const ownSeat =
    isHome &&
    board?.districtLinesLoaded &&
    board.seatCount > 1 &&
    supervisors.length === 1
      ? supervisors[0]
      : null;

  // The reader's own supervisor district, from where they live, filled on
  // the map (#1553). Only in their own county; the map draws it only if it
  // is one of the county's districts.
  const ownDistrictId = isHome
    ? findByType(jurisdictions, "COUNTY_SUPERVISOR_DISTRICT")?.jurisdiction.id
    : undefined;
  const statistics = stats.data?.countyStatistics ?? [];
  const seatCount = board?.loaded ? board.seatCount : 0;
  const voice = voiceOf(
    county,
    statistics,
    seatCount,
    legislature.data?.stateLegislature?.chambers ?? [],
  );
  const activity = civicActivityOf(activityRead.data);
  const activityFailed = Boolean(activityRead.error);
  const facts: CountyFacts = {
    isHome,
    hasVoice: voice !== null,
    hasShape: shapes !== null,
    boardLoaded: Boolean(board?.loaded),
    hasNextMeeting: meeting !== null || meetingFailed,
    // A failed read is said in the band, not shown as no election.
    hasNextElection: election !== null || electionFailed,
    hasOwnSeat: ownSeat !== null,
    hasLegislators: legislators.length > 0,
    hasFigures:
      Boolean(stats.error) ||
      listOf(statistics).some((row) => row.kind === "figure") ||
      activityFailed ||
      activity !== null,
  };
  const dataSources = sourcesRead.data?.countyDataSources ?? null;
  const sourcesFailed = Boolean(sourcesRead.error) && !dataSources;
  const sections = countySections({
    ...facts,
    hasSources: dataSources !== null || sourcesFailed,
  });
  const boardSources = sourcesOf(dataSources, "representatives");
  const hasTopRow = sections[0] === "act";
  const name = label(county.name);

  const render: Record<CountySection, () => React.ReactNode> = {
    act: () => (
      <ActBand
        election={election}
        electionFailed={electionFailed}
        ownSeat={ownSeat}
        board={boardInAct(facts) ? (board?.members ?? null) : null}
        boardSaved={ownSeat ? seat.saved : view.stale}
        legislators={legislators}
        boardSources={boardSources}
      />
    ),
    shape: () =>
      shapes ? (
        <CountyShape shapes={shapes} highlightId={ownDistrictId} />
      ) : null,
    voice: () => (
      <VoiceSection
        voice={voice}
        countyFips={county.fips}
        meeting={meeting}
        meetingFailed={meetingFailed}
        showComment={isHome}
        saved={thresholds.stale || stats.stale || legislature.stale}
        meetingSources={sourcesOf(dataSources, "meetings")}
      />
    ),
    board: () =>
      board ? (
        <BoardSection
          members={board.members}
          seatCount={board.seatCount}
          saved={view.stale}
          sources={boardSources}
        />
      ) : null,
    decisions: () => (
      <Decisions
        county={county}
        statistics={statistics}
        thresholdsSaved={thresholds.stale}
        seatCount={seatCount}
        election={upcoming}
        activity={activity}
        reader={{
          isHome,
          ownSeat,
          // The Act band lists them: only then can a "write" move point there.
          boardContacts: boardInAct(facts) && (board?.members.length ?? 0) > 0,
          homeHref: !isHome && homeFips ? countyHref(homeFips) : null,
          // The Act band quotes the agenda on how to comment.
          commentOnPage: isHome && Boolean(meeting?.publicComment),
        }}
      />
    ),
    figures: () => (
      <EveryFigure
        county={county}
        statistics={statistics}
        seatCount={seatCount}
        failed={Boolean(stats.error)}
        activity={activity}
        activityFailed={activityFailed}
      />
    ),
    sources: () => (
      <CountySourcesSection
        fips={county.fips}
        sources={dataSources?.sources ?? null}
        failed={sourcesFailed}
      />
    ),
  };

  return (
    <article>
      <LevelNav
        current="COUNTY"
        county={{ fips: county.fips, name: county.name }}
      />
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
        <MakeHomeCounty fips={county.fips} />
      </header>
      <div
        className="mt-8 flex flex-col gap-8 min-[1000px]:grid min-[1000px]:grid-cols-3 min-[1000px]:gap-10"
        data-testid="county-sections"
      >
        {sections.map((section) => (
          <div
            key={section}
            data-section={section}
            className={placement(section, hasTopRow)}
          >
            {render[section]()}
          </div>
        ))}
      </div>
    </article>
  );
}

/**
 * A reader who changes their location from their own county's page goes to
 * their new county, rather than staying on the old one as a visitor (#1477).
 * Only after a change: a page opened for another county stays put.
 */
function useFollowHomeCounty(fips: string, homeFips: string | null) {
  const router = useRouter();
  // Per county: a page reused for another county starts afresh.
  const wasHome = useRef<{ fips: string; home: boolean }>({
    fips,
    home: homeFips === fips,
  });
  useEffect(() => {
    if (wasHome.current.fips !== fips) {
      wasHome.current = { fips, home: homeFips === fips };
      return;
    }
    if (homeFips === fips) {
      wasHome.current.home = true;
      return;
    }
    if (wasHome.current.home && homeFips) router.replace(countyHref(homeFips));
  }, [fips, homeFips, router]);
}

/**
 * "I live here", for a visitor who hasn't said where they live (#1479): the
 * shortest way to step 1 of the where-flow, from the county they're on.
 * Only the county's public code is kept, on this device. Nothing for a
 * signed-in reader, whose county is their address, or a visitor who
 * already has one (the header's location chip changes it).
 */
function MakeHomeCounty({ fips }: Readonly<{ fips: string }>) {
  const { t } = useTranslation("map");
  const { source, homeFips, setCounty } = useJurisdictions();
  const [saved, setSaved] = useState(false);
  // The button goes once the county is yours, and the page reorders around
  // it: focus moves to the line saying what happened as it appears, rather
  // than falling to the top of the document with the button.
  const focusOnMount = useCallback(
    (el: HTMLParagraphElement | null) => el?.focus(),
    [],
  );

  if (source !== "device") return null;
  if (saved && homeFips === fips) {
    return (
      <p
        ref={focusOnMount}
        tabIndex={-1}
        className="mt-3 text-sm text-content-dim focus:outline-none"
      >
        {t("countyView.madeHome")}
      </p>
    );
  }
  if (homeFips) return null;
  return (
    <Button
      size="sm"
      variant="secondary"
      className="mt-3"
      onClick={() => {
        setCounty(fips);
        setSaved(true);
      }}
    >
      {t("countyView.makeHome")}
    </Button>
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
