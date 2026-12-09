"use client";

import { useTranslation } from "react-i18next";
import type { CountyStatistic } from "@/lib/graphql/counties";
import { servedOf } from "@/lib/region/county-decisions";
import {
  comparable,
  formatOf,
  marginWorthShowing,
  type CivicActivity,
} from "@/lib/region/county-figures";
import { SourceLink } from "@/components/map/ShapeSources";
import { useDates } from "@/lib/use-dates";
import { useFigureFormat } from "./useFigureFormat";
import {
  DecisionRow,
  Move,
  PRIMARY,
  Sources,
  VisitorMove,
  useStateName,
  type DecisionReader,
} from "./DecisionParts";

/**
 * Who the county serves, and who gets heard (#1553): the people the board's
 * decisions reach, each beside the state's figure, and how often the board
 * met. Shown with any of them (§3).
 */
export function HeardDecision({
  statistics,
  countyFips,
  meetings,
  reader,
}: Readonly<{
  statistics: readonly CountyStatistic[];
  countyFips: string;
  meetings: CivicActivity["meetings"];
  reader: DecisionReader;
}>) {
  const { t } = useTranslation("map");
  const served = servedOf(statistics);
  if (served.length === 0 && !meetings) return null;
  return (
    <DecisionRow
      id="decision-heard"
      eyebrow={t("countyView.decisions.heard.eyebrow")}
      title={t("countyView.decisions.heard.title")}
      lead={
        <>
          <p>{t("countyView.decisions.heard.lead")}</p>
          {meetings && <Meetings meetings={meetings} />}
        </>
      }
      stake={
        served.length > 0 && (
          <>
            <dl className="grid gap-5 sm:grid-cols-2" data-testid="served">
              {served.map((figure) => (
                <Served
                  key={figure.metric}
                  figure={figure}
                  countyFips={countyFips}
                />
              ))}
            </dl>
            <Sources figures={served} />
          </>
        )
      }
      move={<HeardMove reader={reader} />}
    />
  );
}

/** One figure: its value, what it is, and the state's beside it. */
function Served({
  figure,
  countyFips,
}: Readonly<{ figure: CountyStatistic; countyFips: string }>) {
  const { t } = useTranslation("map");
  const format = useFigureFormat();
  const stateName = useStateName(countyFips);
  const kind = formatOf(figure.metric) ?? "number";
  const margin = marginWorthShowing(figure)
    ? t("countyView.figures.margin", {
        margin: format(figure.marginOfError as number, kind),
      })
    : null;
  return (
    <div data-metric={figure.metric} className="flex flex-col">
      <dt className="text-sm text-content">
        {t(`countyView.decisions.heard.labels.${figure.metric}`)}
      </dt>
      <dd className="order-first text-3xl font-bold tabular-nums tracking-tight text-content">
        {format(figure.value, kind)}
        {margin && (
          <span className="ml-2 text-sm font-normal text-content-dim">
            {margin}
          </span>
        )}
      </dd>
      {figure.stateValue !== null && comparable(kind) && stateName && (
        <dd className="text-sm text-content-dim">
          {t("countyView.figures.state", {
            state: stateName,
            value: format(figure.stateValue, kind),
          })}
        </dd>
      )}
    </div>
  );
}

/** How often the board met, cited to the record it's counted from. */
function Meetings({
  meetings,
}: Readonly<{ meetings: NonNullable<CivicActivity["meetings"]> }>) {
  const { t } = useTranslation("map");
  const { retrievedOn } = useDates();
  return (
    <p>
      {t("countyView.decisions.heard.meetings", { count: meetings.count })}{" "}
      <span className="text-xs">
        <SourceLink
          source={{
            name: t("countyView.figures.meetingRecord"),
            url: meetings.sourceUrl,
            retrievedAt: meetings.retrievedAt,
          }}
        >
          {t("countyView.figures.meetingRecord")}
        </SourceLink>
        {", "}
        {t("countyView.figures.retrieved", {
          date: retrievedOn(meetings.retrievedAt),
        })}
      </span>
    </p>
  );
}

/**
 * The move: give public comment at the next meeting, pointing to the
 * agenda's own words on how, quoted with the next meeting. Without them on the
 * page, no move (R4).
 */
function HeardMove({ reader }: Readonly<{ reader: DecisionReader }>) {
  const { t } = useTranslation("map");
  if (!reader.isHome) return <VisitorMove reader={reader} />;
  if (!reader.commentOnPage) return null;
  return (
    <Move
      title={t("countyView.decisions.heard.move.title")}
      body={t("countyView.decisions.heard.move.body")}
      effort={t("countyView.decisions.heard.move.effort")}
    >
      <a href="#county-next-meeting" className={PRIMARY}>
        {t("countyView.decisions.heard.move.how")}
      </a>
    </Move>
  );
}
