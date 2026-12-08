"use client";

import { useTranslation } from "react-i18next";
import type { CountyStatistic, NextElection } from "@/lib/graphql/counties";
import { seatsStakeOf, type SeatsStake } from "@/lib/region/county-decisions";
import { useDates } from "@/lib/use-dates";
import { SourceLink } from "@/components/map/ShapeSources";
import { useFigureFormat } from "./useFigureFormat";
import {
  DecisionRow,
  Hundred,
  Move,
  PRIMARY,
  Sources,
  VisitorMove,
  type DecisionReader,
} from "./DecisionParts";

/** Today on the reader's calendar, YYYY-MM-DD. */
function today(): string {
  return new Date().toLocaleDateString("en-CA");
}

/**
 * Who holds the seats (#1553): of every 100 registered voters, how many
 * didn't vote at the last election, drawn as a hundred. Its "when" is the
 * next election on the county's calendar, the only date the row has a
 * source for (R4). Shown only with both of one election's figures (§3).
 */
export function SeatsDecision({
  statistics,
  seatCount,
  election,
  reader,
}: Readonly<{
  statistics: readonly CountyStatistic[];
  seatCount: number;
  election: NextElection | null;
  reader: DecisionReader;
}>) {
  const { t } = useTranslation("map");
  const { formatDate, retrievedOn } = useDates();
  const stake = seatsStakeOf(statistics);
  if (!stake) return null;
  // A county's own special election may carry only measures: its date
  // isn't the seats' (R4).
  const next = election && !election.countySpecial ? election : null;
  return (
    <DecisionRow
      id="decision-seats"
      eyebrow={t("countyView.decisions.seats.eyebrow")}
      title={
        seatCount > 0
          ? t("countyView.decisions.seats.title", { count: seatCount })
          : t("countyView.decisions.seats.titleUnknown")
      }
      when={
        next
          ? t("countyView.decisions.seats.when", {
              date: formatDate(next.date),
            })
          : undefined
      }
      whenSource={
        next && (
          <>
            <SourceLink
              source={{
                name: next.name,
                url: next.sourceUrl,
                retrievedAt: next.retrievedAt,
              }}
            >
              {t("countyView.decisions.seats.whenSource")}
            </SourceLink>
            {", "}
            {t("countyView.figures.retrieved", {
              date: retrievedOn(next.retrievedAt),
            })}
          </>
        )
      }
      lead={<p>{t("countyView.decisions.seats.lead")}</p>}
      stake={<SeatsStakeView stake={stake} />}
      move={<SeatsMove election={election} reader={reader} />}
    />
  );
}

function SeatsStakeView({ stake }: Readonly<{ stake: SeatsStake }>) {
  const { t } = useTranslation("map");
  const format = useFigureFormat();
  const election = stake.ballots.vintage;
  const didNot = stake.registered.value - stake.ballots.value;
  return (
    <>
      <p className="text-content">
        <span className="mr-2 text-4xl font-bold tabular-nums tracking-tight">
          {stake.skipped}
        </span>
        <span className="text-lg font-semibold">
          {t("countyView.decisions.seats.skipped", { election })}
        </span>
      </p>
      <Hundred
        testId="turnout"
        parts={[
          {
            key: "voted",
            label: t("countyView.decisions.seats.voted"),
            count: stake.voted,
            figure: format(stake.ballots.value, "number"),
            tone: "bg-content",
          },
          {
            key: "didNot",
            label: t("countyView.decisions.seats.didNot"),
            count: stake.skipped,
            figure: format(didNot, "number"),
            tone: "border border-content-dim bg-transparent",
          },
        ]}
      />
      <p className="text-xs text-content-dim">
        {stake.turnout
          ? t("countyView.decisions.seats.workingPublished")
          : t("countyView.decisions.seats.working")}
      </p>
      <Sources
        figures={[
          stake.registered,
          stake.ballots,
          ...(stake.turnout ? [stake.turnout] : []),
        ]}
      />
    </>
  );
}

/**
 * The seats move: register by the deadline the election's calendar states,
 * while it is ahead, linked to that calendar. With no stated deadline, or
 * one passed, there is nothing to point to, and no move (R4).
 */
function SeatsMove({
  election,
  reader,
}: Readonly<{ election: NextElection | null; reader: DecisionReader }>) {
  const { t } = useTranslation("map");
  const { formatDate } = useDates();
  if (!reader.isHome) return <VisitorMove reader={reader} />;
  const deadline = election?.registrationDeadline;
  if (!election || !deadline || deadline < today()) return null;
  return (
    <Move
      title={t("countyView.decisions.seats.move.title")}
      body={t("countyView.decisions.seats.move.body", {
        date: formatDate(deadline),
      })}
      effort={t("countyView.decisions.seats.move.effort")}
    >
      {election.sourceUrl.startsWith("https://") && (
        <a
          href={election.sourceUrl}
          target="_blank"
          rel="noopener noreferrer"
          className={PRIMARY}
        >
          {t("countyView.decisions.seats.move.calendar")}
        </a>
      )}
    </Move>
  );
}
