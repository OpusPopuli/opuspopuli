"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";

import Link from "next/link";
import { useQuery } from "@apollo/client/react";
import { useTranslation } from "react-i18next";
import {
  GET_MEETINGS,
  GET_REPRESENTATIVES,
  type MeetingsData,
  type RepresentativesData,
} from "@/lib/graphql/region";
import {
  GET_COUNTY_THRESHOLDS,
  type CountyThresholdsData,
} from "@/lib/graphql/counties";
import {
  ActivityRow,
  BuildingTag,
  DetailRow,
  IndexRow,
  LayerPageShell,
  LayerSection,
  Ledger,
} from "@/components/region/LayerPageShell";
import { LoadingSkeleton } from "@/components/region/ListStates";
import { RegionPageHeader } from "@/components/region/RegionPageHeader";
import {
  CountySwitcher,
  VisitingNotice,
} from "@/components/region/CountySwitcher";
import { useJurisdictions } from "@/components/region/JurisdictionsContext";
import { NoLocationState } from "@/components/region/NoLocationState";
import { useCountySupervisors } from "@/lib/hooks/useCountySupervisors";
import { VisitorLocationControl } from "@/components/region/LocateForm";
import {
  COUNTY_BOARD_CHAMBER,
  COUNTY_MEETING_BODY,
  findByType,
} from "@/lib/region-stack";
import { STATEWIDE_INITIATIVE } from "@/lib/graphql/counties";
import { formatDate } from "@/lib/format";
import {
  COUNTY_SHAPES,
  isCountyFips,
  type CountyShapes,
  type CountyShapesData,
} from "@/lib/graphql/shapes";
import { CountyShape } from "@/components/map/CountyShape";

const RECENT_LIMIT = 5;

/**
 * Wide enough to clear the entire non-county population of the meetings
 * table many times over (13 legislative rows against 507 board ones today),
 * so the five shown are genuinely the five most recent board meetings.
 */
const MEETING_PROBE_SIZE = 100;

/** "Lynda Hopkins" -> "Hopkins". Surnames alone read as a board roster. */
function lastName(name: string): string {
  const parts = name.trim().split(/\s+/);
  return parts[parts.length - 1] || name;
}

/**
 * The county layer page (#1195).
 *
 * Two parts, like every layer page: who governs here, then what's here.
 *
 * The §9118 threshold appears exactly once, in the header, as a cited fact —
 * not as a per-row "what it would take" column, which was cut from this epic
 * on 2026-09-09. Do not reintroduce it here without revisiting that.
 */
interface CountyLayerViewProps {
  /** The county named in the URL, read on the server (page.tsx). */
  readonly initialShapes?: CountyShapes | null;
}

/**
 * The viewed county's shapes (#1498). The server drew the county the URL
 * names; a home county with no ?fips= is only known here, so the browser
 * reads that one itself.
 */
function useViewedCountyShapes(
  initialShapes: CountyShapes | null | undefined,
  viewedFips: string | undefined,
) {
  const serverShapes =
    initialShapes && initialShapes.fips === viewedFips ? initialShapes : null;
  const { data } = useQuery<CountyShapesData>(COUNTY_SHAPES, {
    variables: { fips: viewedFips },
    skip: !isCountyFips(viewedFips) || serverShapes !== null,
  });
  return {
    serverShapes,
    countyShapes: serverShapes ?? data?.countyShapes ?? null,
  };
}

/** The reader's home county, and which county this page is reading. */
function resolveViewedCounty(
  jurisdictions: Parameters<typeof findByType>[0],
  requestedFips: string | undefined,
) {
  const home = findByType(jurisdictions, "COUNTY");
  const homeFips = home?.jurisdiction.fipsCode ?? undefined;
  const visiting = Boolean(requestedFips && requestedFips !== homeFips);
  return {
    home,
    homeFips,
    visiting,
    viewedFips: visiting ? requestedFips : homeFips,
  };
}

/** Only the reader's own district is filled, and only in their own county. */
function homeDistrictOf(
  jurisdictions: Parameters<typeof findByType>[0],
): string | undefined {
  return findByType(jurisdictions, "COUNTY_SUPERVISOR_DISTRICT")?.jurisdiction
    .id;
}

/**
 * The reader's location is only known in the browser, but the county the
 * URL names is drawn already: this is what the server's HTML carries.
 */
function CountyLoading({ shapes }: Readonly<{ shapes: CountyShapes | null }>) {
  return (
    <div className="mx-auto max-w-3xl px-8 py-12">
      {shapes && (
        <div className="mb-8">
          <CountyShape shapes={shapes} />
        </div>
      )}
      <LoadingSkeleton count={3} height="h-20" />
    </div>
  );
}

function CountyLayerPageInner({ initialShapes }: CountyLayerViewProps) {
  const { t, i18n } = useTranslation("region");

  const { jurisdictions, loading, source } = useJurisdictions();
  const searchParams = useSearchParams();

  // ?fips= chooses which county is being READ. It never moves home: that
  // comes from the reader's resolved jurisdiction and nothing on this page
  // can change it.
  const requestedFips = searchParams.get("fips") ?? undefined;

  // Derived above the queries so the home-scoped ones can be skipped: while
  // visiting, every consumer of them sits behind {!visiting && …}, so they
  // would fetch a hundred meeting rows and a board roster to throw away.
  const { home, homeFips, visiting, viewedFips } = resolveViewedCounty(
    jurisdictions,
    requestedFips,
  );

  const supervisors = useCountySupervisors({ skip: visiting });

  const { serverShapes, countyShapes } = useViewedCountyShapes(
    initialShapes,
    viewedFips,
  );
  const homeDistrictId = visiting ? undefined : homeDistrictOf(jurisdictions);
  const { data: thresholds } = useQuery<CountyThresholdsData>(
    GET_COUNTY_THRESHOLDS,
  );
  // The table mixes county board meetings with legislative ones and has no
  // jurisdiction column (#1139), so the county rows have to be picked out
  // here. The probe is deliberately far wider than the five rows shown:
  // with a narrow window a burst of Assembly meetings — which cluster at
  // the top, 11 of the newest 25 today — pushes every board meeting out and
  // empties this section while hundreds exist. A server-side filter is the
  // real fix and lands with #1139.
  const { data: meetingData } = useQuery<MeetingsData>(GET_MEETINGS, {
    variables: { take: MEETING_PROBE_SIZE },
    skip: visiting,
  });

  // The whole board, not just the reader's seat: myCountySupervisors is
  // district-filtered once a supervisorial boundary resolves (#1136), so it
  // cannot answer "how many seats" or "who are the others".
  const { data: boardData } = useQuery<RepresentativesData>(
    GET_REPRESENTATIVES,
    {
      variables: { take: 20, chamber: COUNTY_BOARD_CHAMBER },
      skip: visiting,
    },
  );

  // Captured once per mount: Date.now() in a render path is impure
  // (react-hooks/purity) and would re-split past from upcoming on every
  // re-render. Meeting boundaries are days apart; mount-time is ample.
  const [nowMs] = useState(() => Date.now());

  if (loading) return <CountyLoading shapes={serverShapes} />;

  const county = home;
  if (!county) {
    return (
      <div className="mx-auto max-w-3xl px-8 py-12">
        <NoLocationState />
      </div>
    );
  }

  const seat = supervisors.length === 1 ? supervisors[0] : null;

  // Matched on FIPS, never on name: two answers to "what is 06097 called"
  // is exactly the drift #1105 refused to introduce.
  const allCounties = thresholds?.countyThresholds ?? [];

  // Only countyThresholds covers all 58. Supervisors, meetings and the board
  // roster are home-scoped, which is why a visited county shows figures and
  // nothing else — the honest shape, not a limitation papered over.
  const threshold = allCounties.find((c) => c.fips === viewedFips);

  // ?fips= is user-controlled, so an unknown value has to be an explicit
  // state. Without this the page rendered with name="" — and because the
  // header only emits an <h1> when it has a title, the result was a
  // headingless page telling the reader "you don't live here" under no
  // title at all.
  const unknownCounty = visiting && !threshold;

  // `meetings` has no jurisdiction filter (#1139), so county activity is
  // separated by its own `body` rather than assumed. State meetings sit in
  // the same table and would otherwise render here as county business.
  const allMeetings = meetingData?.meetings.items ?? [];
  const boardMeetings = allMeetings.filter(
    (m) => m.body === COUNTY_MEETING_BODY,
  );

  // The feed is scheduledAt-descending, so future meetings sit at the head
  // of it. Rendering those under "what the county did" reported meetings
  // that have not happened as things it had already done.
  const scheduled = (m: { scheduledAt?: string | null }) =>
    m.scheduledAt ? Date.parse(m.scheduledAt) : Number.NaN;

  const nextMeeting = boardMeetings
    .filter((m) => scheduled(m) > nowMs)
    .sort((a, b) => scheduled(a) - scheduled(b))[0];

  const meetings = boardMeetings
    .filter((m) => scheduled(m) <= nowMs)
    .slice(0, RECENT_LIMIT);

  const board = boardData?.representatives.items ?? [];
  const otherSeats = board.filter((r) => r.id !== seat?.id);

  // "None in the records we looked at" is a different claim from "none
  // exist", and only the first is ours to make while the probe is bounded.
  const probeSaturated = allMeetings.length === MEETING_PROBE_SIZE;

  const nf = new Intl.NumberFormat(i18n.language);

  if (unknownCounty) {
    return (
      <div className="mx-auto max-w-3xl px-8 py-12">
        <RegionPageHeader title={t("switcher.unknown.title")} />
        <p className="mt-4 text-content-dim">
          {t("switcher.unknown.body", { fips: requestedFips })}
        </p>
        <p className="mt-6">
          <Link
            href="/region/county"
            className="text-info underline underline-offset-4 hover:text-info-strong"
          >
            {t("switcher.unknown.back", {
              home: home.jurisdiction.name,
            })}
          </Link>
        </p>
      </div>
    );
  }

  return (
    <LayerPageShell
      level="COUNTY"
      control={
        <CountySwitcher
          counties={allCounties}
          homeFips={homeFips}
          selectedFips={viewedFips}
        />
      }
      levelLabel={t("stack.levels.county")}
      name={visiting ? (threshold?.name ?? "") : county.jurisdiction.name}
      meta={[
        t("stack.county.board"),
        board.length > 0
          ? t("layer.county.seats", { count: board.length })
          : null,
        nextMeeting?.scheduledAt
          ? t("layer.county.nextMeeting", {
              when: formatDate(nextMeeting.scheduledAt),
            })
          : null,
      ]
        .filter(Boolean)
        .join(" · ")}
      header={
        <>
          {visiting && <VisitingNotice homeName={home?.jurisdiction.name} />}

          {countyShapes && (
            <div className="mt-8">
              <CountyShape shapes={countyShapes} highlightId={homeDistrictId} />
            </div>
          )}

          {threshold ? (
            <div className="mt-8">
              <div className="border-l-[3px] border-accent bg-surface-sunk px-6 py-5">
                <p className="font-serif text-5xl leading-none tabular-nums text-content">
                  {nf.format(threshold.signaturesRequired)}
                </p>
                <p className="mt-3 font-semibold text-content">
                  {t("layer.county.thresholdLead")}
                </p>
                <p className="mt-0.5 text-sm text-content-dim">
                  {t("layer.county.threshold")}
                </p>
              </div>
              <p className="mt-3 text-sm text-content-dim">
                {t("layer.county.statewide", {
                  statewide: nf.format(STATEWIDE_INITIATIVE.statute),
                })}{" "}
                <a
                  href={threshold.sourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline"
                >
                  {t("layer.county.thresholdSource", {
                    year: threshold.gubernatorialYear,
                  })}
                </a>
              </p>
            </div>
          ) : null}
        </>
      }
    >
      {!visiting && (
        <>
          {seat && (
            <LayerSection title={t("layer.county.yourSeatSection")}>
              <DetailRow
                strong
                label={
                  <Link
                    href={`/region/representatives/${seat.id}`}
                    prefetch={false}
                    className="underline decoration-line underline-offset-4 hover:decoration-accent"
                  >
                    {seat.district
                      ? t("stack.county.seatValue", {
                          district: seat.district,
                          name: seat.name,
                        })
                      : seat.name}
                  </Link>
                }
                detail={<SeatSource fromAccount={source === "account"} />}
              />
              {otherSeats.length > 0 && (
                <DetailRow
                  label={t("layer.county.otherSeats", {
                    count: otherSeats.length,
                  })}
                  detail={
                    <Link
                      href="/region/representatives"
                      className="underline decoration-line underline-offset-4 hover:decoration-accent"
                    >
                      {otherSeats.map((r) => lastName(r.name)).join(" · ")} →
                    </Link>
                  }
                />
              )}
            </LayerSection>
          )}

          <Ledger when={t("layer.when")} what={t("layer.county.whatDid")}>
            {meetings.length === 0 ? (
              <p className="py-5 text-sm text-content-dim">
                {t(
                  probeSaturated
                    ? "layer.county.noMeetingsInWindow"
                    : "layer.county.noMeetings",
                )}
              </p>
            ) : (
              meetings.map((m) => (
                <ActivityRow
                  key={m.id}
                  what={m.title}
                  sub={m.body}
                  when={m.scheduledAt ? formatDate(m.scheduledAt) : null}
                  href="/region/meetings"
                />
              ))
            )}
          </Ledger>

          <LayerSection title={t("layer.alsoHere")}>
            <IndexRow
              label={t("layer.county.meetings")}
              href="/region/meetings"
              count={t("layer.seeAll")}
            />
            {/* The rows exist — 12 Sonoma measures carry
            propositions.region_plugin_name — but that column is not on the
            GraphQL model and there is no filter arg, so they cannot be
            counted or listed scoped to this county yet. "Building" claimed
            we held nothing, which was false; this says what is actually
            true. Exposing the field is #1202. */}
            <IndexRow
              label={t("layer.county.measures")}
              count={
                <span className="text-content-dim">
                  {t("layer.county.measuresPending")}
                </span>
              }
            />
            <IndexRow
              label={t("layer.county.filers")}
              count={<BuildingTag label={t("layer.building")} />}
            />
            {/* No href: county civics is not scraped. The region package's
                civics sources are all state-level, so linking this to
                /region/how-it-works would show state process under a county
                heading — which is worse than saying nothing. */}
            <IndexRow
              label={t("layer.howItWorks")}
              count={<BuildingTag label={t("layer.building")} />}
            />
          </LayerSection>
        </>
      )}
      <VisitorLocationControl />
    </LayerPageShell>
  );
}

/**
 * Where the reader's seat came from (#1456): their account's address, with a
 * way to fix it in settings, or a location saved on this device, which the
 * location control below the page changes.
 */
function SeatSource({ fromAccount }: { readonly fromAccount: boolean }) {
  const { t } = useTranslation("region");
  if (!fromAccount) return <>{t("layer.county.resolvedFromDevice")}</>;
  return (
    <>
      {t("layer.county.resolvedFrom")}{" "}
      <Link href="/settings" className="underline">
        {t("stack.county.wrongSeat")}
      </Link>
    </>
  );
}

/**
 * useSearchParams needs a Suspense boundary in the App Router. The viewed
 * county lives in the URL so a visited county is shareable and survives the
 * back button.
 */
export function CountyLayerView({ initialShapes }: CountyLayerViewProps) {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-3xl px-8 py-12">
          <LoadingSkeleton count={3} height="h-20" />
        </div>
      }
    >
      <CountyLayerPageInner initialShapes={initialShapes} />
    </Suspense>
  );
}
