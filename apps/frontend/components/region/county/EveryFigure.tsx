"use client";

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { CountyStatistic, CountyThreshold } from "@/lib/graphql/counties";
import {
  comparable,
  fromCensusApi,
  listOf,
  marginWorthShowing,
  type CivicActivity,
  type ListedFigure,
} from "@/lib/region/county-figures";
import { SPENDING_AREAS } from "@/lib/region/county-decisions";
import {
  countyPopulationOf,
  perSeatOf,
  type SourcedPopulation,
} from "@/lib/region/county-voice";
import { SourceLink } from "@/components/map/ShapeSources";
import { useDates } from "@/lib/use-dates";
import { useFigureFormat } from "./useFigureFormat";
import { useStateName } from "./DecisionParts";

const AREAS: ReadonlySet<string> = new Set(SPENDING_AREAS);

/**
 * Every figure, with its source (#1553, plan R8): the same numbers as the
 * decision rows, plain, for anyone checking the working. Each links to
 * where it came from and says when it was read; a derived one says how it
 * is worked out. A failed read is said here, rather than shown as none.
 */
export function EveryFigure({
  county,
  statistics,
  seatCount,
  failed = false,
  activity = null,
  activityFailed = false,
}: Readonly<{
  county: CountyThreshold;
  statistics: readonly CountyStatistic[];
  seatCount: number;
  /** The figures couldn't be read. */
  failed?: boolean;
  activity?: CivicActivity | null;
  /** The meetings and measures couldn't be read. */
  activityFailed?: boolean;
}>) {
  const { t } = useTranslation("map");
  const rows = failed ? [] : listOf(statistics);
  const population = countyPopulationOf(county, statistics);
  // The Census API's terms ask for its notice wherever its figures show,
  // the decision rows above included: they show the same ones.
  const census = rows.some(
    (row) => row.kind === "figure" && fromCensusApi(row.figure.statistic),
  );

  return (
    <section aria-labelledby="county-figures">
      <h2 id="county-figures" className="font-serif text-2xl text-content">
        {t("countyView.figures.title")}
      </h2>
      <p className="mt-1 text-sm text-content-dim">
        {t("countyView.figures.lead")}
      </p>
      {failed && (
        <p role="status" className="mt-3 text-sm text-content-dim">
          {t("countyView.figures.failed")}
        </p>
      )}
      <dl className="mt-6 grid gap-x-10 min-[1000px]:grid-cols-2">
        {rows.map((row) => {
          switch (row.kind) {
            case "perSeat":
              return (
                <PerSeat
                  key="perSeat"
                  population={population}
                  seatCount={seatCount}
                />
              );
            case "signatures":
              return <Signatures key="signatures" county={county} />;
            case "figure":
              return (
                <Listed
                  key={row.figure.metric}
                  figure={row.figure}
                  countyFips={county.fips}
                />
              );
          }
        })}
        {activity && <Activity activity={activity} />}
      </dl>
      {activityFailed && (
        <p role="status" className="mt-3 text-sm text-content-dim">
          {t("countyView.figures.activityFailed")}
        </p>
      )}
      {census && (
        <p className="mt-6 text-xs text-content-dim">
          {t("countyView.figures.censusNotice")}
        </p>
      )}
    </section>
  );
}

/** One row: a label and value, then what it rests on. */
function Row({
  metric,
  label,
  value,
  children,
}: Readonly<{
  metric: string;
  label: string;
  value: ReactNode;
  children: ReactNode;
}>) {
  return (
    <div
      data-metric={metric}
      className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 border-b border-line py-3"
    >
      <dt className="text-sm text-content">{label}</dt>
      <dd className="text-right text-sm font-semibold tabular-nums text-content">
        {value}
      </dd>
      <dd className="col-span-2 text-xs text-content-dim">{children}</dd>
    </div>
  );
}

/** A loaded figure, with its margin and its state's where they say something. */
function Listed({
  figure,
  countyFips,
}: Readonly<{ figure: ListedFigure; countyFips: string }>) {
  const { t } = useTranslation("map");
  const { retrievedOn } = useDates();
  const format = useFigureFormat();
  const stateName = useStateName(countyFips);
  const s = figure.statistic;
  const label = AREAS.has(figure.metric)
    ? t("countyView.figures.labels.area", {
        area: t(`countyView.figures.areas.${figure.metric}`),
      })
    : t(`countyView.figures.labels.${figure.metric}`);
  const margin = marginWorthShowing(s)
    ? ` ${t("countyView.figures.margin", {
        margin: format(s.marginOfError as number, figure.format),
      })}`
    : "";
  const state =
    s.stateValue !== null && comparable(figure.format) && stateName !== null
      ? t("countyView.figures.state", {
          state: stateName,
          value: format(s.stateValue, figure.format),
        })
      : null;
  return (
    <Row
      metric={figure.metric}
      label={label}
      value={`${format(s.value, figure.format)}${margin}`}
    >
      {state && <>{state}. </>}
      <SourceLink
        source={{
          name: s.sourceName,
          url: s.sourceUrl,
          retrievedAt: s.retrievedAt,
        }}
      >
        {s.sourceName}
        <span className="sr-only">
          {" "}
          {t("countyView.figures.sourceFor", { figure: label })}
        </span>
      </SourceLink>
      {", "}
      {t("countyView.figures.provenance", {
        vintage: s.vintage,
        date: retrievedOn(s.retrievedAt),
      })}
    </Row>
  );
}

/**
 * Residents per seat: derived, so it says how, beside the population's
 * source: the same population the voice section divides (#1553).
 */
function PerSeat({
  population,
  seatCount,
}: Readonly<{ population: SourcedPopulation | null; seatCount: number }>) {
  const { t } = useTranslation("map");
  const format = useFigureFormat();
  const perSeat = perSeatOf(population, seatCount);
  if (perSeat === null || !population) return null;
  const label = t("countyView.figures.labels.residentsPerSeat");
  return (
    <Row
      metric="residents_per_seat"
      label={label}
      value={format(perSeat, "number")}
    >
      {t("countyView.figures.residentsPerSeatWorking", { count: seatCount })}{" "}
      <SourceLink
        source={{
          name: label,
          url: population.sourceUrl,
          retrievedAt: population.retrievedAt ?? "",
        }}
      >
        {population.sourceName ?? t("countyView.figures.labels.population")}
        <span className="sr-only">
          {" "}
          {t("countyView.figures.sourceFor", { figure: label })}
        </span>
      </SourceLink>
    </Row>
  );
}

/** The signatures a county measure needs, from the county's threshold. */
function Signatures({ county }: Readonly<{ county: CountyThreshold }>) {
  const { t } = useTranslation("map");
  const { retrievedOn } = useDates();
  const format = useFigureFormat();
  const label = t("countyView.figures.labels.signatures");
  return (
    <Row
      metric="signatures"
      label={label}
      value={format(county.signaturesRequired, "number")}
    >
      <SourceLink
        source={{
          name: label,
          url: county.sourceUrl,
          retrievedAt: county.retrievedAt,
        }}
      >
        {t("countyView.decisions.ballot.signaturesSource")}
        <span className="sr-only">
          {" "}
          {t("countyView.figures.sourceFor", { figure: label })}
        </span>
      </SourceLink>
      {", "}
      {t("countyView.figures.retrieved", {
        date: retrievedOn(county.retrievedAt),
      })}
    </Row>
  );
}

/** The meetings held, and the measures on recent ballots, with their record. */
function Activity({ activity }: Readonly<{ activity: CivicActivity }>) {
  const { t } = useTranslation("map");
  const { retrievedOn } = useDates();
  const format = useFigureFormat();
  const measures = activity.ballots.reduce((n, b) => n + b.measures.length, 0);
  return (
    <>
      {activity.meetings && (
        <Row
          metric="meetings"
          label={t("countyView.figures.labels.meetings")}
          value={format(activity.meetings.count, "number")}
        >
          <SourceLink
            source={{
              name: t("countyView.figures.meetingRecord"),
              url: activity.meetings.sourceUrl,
              retrievedAt: activity.meetings.retrievedAt,
            }}
          >
            {t("countyView.figures.meetingRecord")}
          </SourceLink>
          {", "}
          {t("countyView.figures.retrieved", {
            date: retrievedOn(activity.meetings.retrievedAt),
          })}
        </Row>
      )}
      {measures > 0 && (
        <Row
          metric="measures"
          label={t("countyView.figures.labels.measures")}
          value={format(measures, "number")}
        >
          {t("countyView.figures.measuresWhere")}
        </Row>
      )}
    </>
  );
}
