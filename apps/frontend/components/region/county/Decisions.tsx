"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";
import { useGovernmentNames } from "@/lib/region/government-names";
import type {
  CountyStatistic,
  CountyThreshold,
  NextElection,
} from "@/lib/graphql/counties";
import {
  ballotStakeOf,
  moneyStakeOf,
  type BallotStake,
  type MoneySplit,
  type MoneyStake,
} from "@/lib/region/county-decisions";
import type { CivicActivity } from "@/lib/region/county-figures";
import { SourceLink } from "@/components/map/ShapeSources";
import { useDates } from "@/lib/use-dates";
import { LawNote, MeasureLinks } from "./CountySections";
import { useFigureFormat } from "./useFigureFormat";
import {
  DecisionRow,
  Move,
  PRIMARY,
  Sources,
  SupervisorLink,
  VisitorMove,
  type DecisionReader,
} from "./DecisionParts";
import { SeatsDecision } from "./SeatsDecision";
import { LandDecision } from "./LandDecision";
import { HeardDecision } from "./HeardDecision";

export type { DecisionReader } from "./DecisionParts";

/**
 * The county's decisions (#1553, plan R8): each the board's to make, with
 * the figures that make it matter and what the reader can do about it, in
 * the design's order: the seats, the money, land use, the ballot, and who
 * gets heard. A decision is shown only with a sourced stake (§3); the
 * ballot's needs only the county's threshold, so there is always one.
 */
export function Decisions({
  county,
  statistics,
  thresholdsSaved = false,
  seatCount = 0,
  election = null,
  activity = null,
  reader,
}: Readonly<{
  county: CountyThreshold;
  statistics: readonly CountyStatistic[];
  /** The county's threshold is the device's saved copy (#1551). */
  thresholdsSaved?: boolean;
  /** The board's seats, when its roster is loaded; 0 when it isn't. */
  seatCount?: number;
  /** The next election on the county's calendar, when there is one. */
  election?: NextElection | null;
  /** The board's meetings and the county's recent measures. */
  activity?: CivicActivity | null;
  reader: DecisionReader;
}>) {
  const money = moneyStakeOf(statistics);
  const ballot = ballotStakeOf(county, statistics);
  return (
    <div className="divide-y divide-line border-t border-line">
      <SeatsDecision
        statistics={statistics}
        seatCount={seatCount}
        election={election}
        reader={reader}
      />
      {money && <MoneyDecision stake={money} reader={reader} />}
      <LandDecision
        statistics={statistics}
        countyFips={county.fips}
        reader={reader}
      />
      <BallotDecision
        stake={ballot}
        county={county}
        saved={thresholdsSaved}
        ballots={activity?.ballots ?? []}
        reader={reader}
      />
      <HeardDecision
        statistics={statistics}
        countyFips={county.fips}
        meetings={activity?.meetings ?? null}
        reader={reader}
      />
    </div>
  );
}

/**
 * Where the money goes (#1553): the county's total and, when the areas can
 * be ranked, every $100 it spent split by area.
 */
function MoneyDecision({
  stake,
  reader,
}: Readonly<{ stake: MoneyStake; reader: DecisionReader }>) {
  const { t } = useTranslation("map");
  const format = useFigureFormat();
  return (
    <DecisionRow
      id="decision-money"
      eyebrow={t("countyView.decisions.money.eyebrow")}
      title={t("countyView.decisions.money.title", {
        amount: format(stake.total.value, "usdCompact"),
      })}
      lead={
        stake.perResident && (
          <p>
            {t("countyView.decisions.money.perResident", {
              amount: format(stake.perResident.value, "usd"),
              vintage: stake.total.vintage,
            })}
          </p>
        )
      }
      stake={
        <>
          {stake.split && <MoneySplitChart stake={stake} split={stake.split} />}
          <Sources figures={stake.sources} />
        </>
      }
      move={<MoneyMove reader={reader} />}
    />
  );
}

/** Every $100 by area, a square a dollar, with its working. */
function MoneySplitChart({
  stake,
  split,
}: Readonly<{ stake: MoneyStake; split: MoneySplit }>) {
  const { t } = useTranslation("map");
  const format = useFigureFormat();
  const areaName = (area: string) =>
    area === "outside"
      ? t("countyView.decisions.money.outside")
      : t(`countyView.figures.areas.${area}`);
  const [top] = split.shares;
  return (
    <>
      <h3 className="text-lg font-semibold text-content">
        {t("countyView.decisions.money.chart", {
          vintage: stake.total.vintage,
        })}
      </h3>
      <ul className="space-y-1.5" data-testid="money-shares">
        {split.shares.map((share) => (
          <li
            key={share.area}
            className="grid grid-cols-[minmax(0,1fr)_3rem] items-center gap-x-3 text-sm sm:grid-cols-[12rem_3rem_minmax(0,1fr)]"
          >
            <span className="text-content">{areaName(share.area)}</span>
            <span className="text-right font-bold tabular-nums text-content">
              {format(share.dollars, "usd")}
            </span>
            <span
              aria-hidden="true"
              className="col-span-2 grid max-w-60 grid-cols-[repeat(20,minmax(0,1fr))] gap-0.5 sm:col-span-1"
            >
              {/* A dollar each, twenty to a row. */}
              {Array.from({ length: share.dollars }, (_, i) => (
                <span
                  key={i}
                  className={`h-3.5 rounded-[1px] ${unitTone(share.area, share === top)}`}
                />
              ))}
            </span>
          </li>
        ))}
      </ul>
      <p className="text-sm text-content-dim">
        {t("countyView.decisions.money.largest", {
          area: areaName(top.area),
          amount: format(top.amount, "usdCompact"),
        })}
      </p>
      {split.closeBehind && (
        <p className="text-sm text-content-dim">
          {t("countyView.decisions.money.closeBehind", {
            area: areaName(split.closeBehind.area),
            amount: format(split.closeBehind.amount, "usdCompact"),
          })}
        </p>
      )}
      <p className="text-xs text-content-dim">
        {t("countyView.decisions.money.working", {
          total: format(stake.total.value, "usdCompact"),
        })}
      </p>
    </>
  );
}

/**
 * The money move: write to your supervisor, or to the board when its
 * contacts are on the page. With neither, there is no one to point to, and
 * no move (R4). A visitor's points home.
 */
function MoneyMove({ reader }: Readonly<{ reader: DecisionReader }>) {
  const { t } = useTranslation("map");
  const { boardMember } = useGovernmentNames();
  if (!reader.isHome) return <VisitorMove reader={reader} />;
  if (!reader.ownSeat && !reader.boardContacts) return null;
  return (
    <Move
      title={t("countyView.decisions.money.move.title", { boardMember })}
      body={t("countyView.decisions.money.move.body")}
      effort={t("countyView.decisions.money.move.effort")}
    >
      <SupervisorLink reader={reader} />
    </Move>
  );
}

/** The squares' tone: the largest area in ink, what's outside hatched. */
function unitTone(area: string, largest: boolean): string {
  if (largest) return "bg-content";
  if (area === "outside") return "border border-content-dim bg-transparent";
  return "bg-content-dim";
}

/** What goes on the ballot (#1553): the signatures, against the electorate. */
function BallotDecision({
  stake,
  county,
  saved,
  ballots,
  reader,
}: Readonly<{
  stake: BallotStake;
  county: CountyThreshold;
  saved: boolean;
  /** The county's last ballots held that carried measures. */
  ballots: CivicActivity["ballots"];
  reader: DecisionReader;
}>) {
  const { t } = useTranslation("map");
  const { retrievedOn } = useDates();
  const format = useFigureFormat();
  const signatures = format(stake.signatures, "number");
  return (
    <DecisionRow
      id="decision-ballot"
      eyebrow={t("countyView.decisions.ballot.eyebrow")}
      title={t("countyView.decisions.ballot.title")}
      saved={saved}
      lead={
        <>
          <p>{t("countyView.decisions.ballot.lead")}</p>
          <LawNote law={county.legalBasis ?? null} />
        </>
      }
      stake={
        <>
          <p className="text-content">
            <span className="mr-2 text-4xl font-bold tabular-nums tracking-tight">
              {signatures}
            </span>
            <span className="text-lg font-semibold">
              {t("countyView.decisions.ballot.signatures")}
            </span>
          </p>
          {stake.registered && <Electorate stake={stake} />}
          <p className="text-xs text-content-dim">
            <SourceLink
              source={{
                name: t("countyView.decisions.ballot.signaturesSource"),
                url: county.sourceUrl,
                retrievedAt: county.retrievedAt,
              }}
            >
              {t("countyView.decisions.ballot.signaturesSource")}
            </SourceLink>
            {", "}
            {t("countyView.figures.retrieved", {
              date: retrievedOn(county.retrievedAt),
            })}
          </p>
          {stake.registered && (
            <Sources
              figures={[
                stake.registered,
                ...(stake.ballots ? [stake.ballots] : []),
              ]}
            />
          )}
          {ballots.length > 0 && <RecentMeasures ballots={ballots} />}
        </>
      }
      move={
        reader.isHome ? (
          <Move
            title={t("countyView.decisions.ballot.move.title")}
            body={t("countyView.decisions.ballot.move.body")}
            effort={t("countyView.decisions.ballot.move.effort")}
          >
            <Link href="/petition/capture" className={PRIMARY}>
              {t("countyView.decisions.ballot.move.scan")}
            </Link>
          </Move>
        ) : (
          <VisitorMove reader={reader} />
        )
      }
    />
  );
}

/**
 * The signatures drawn against the registered voters and those who voted,
 * to scale, with the shares written out beside how they're worked out.
 */
function Electorate({ stake }: Readonly<{ stake: BallotStake }>) {
  const { t } = useTranslation("map");
  const format = useFigureFormat();
  const registered = stake.registered as CountyStatistic;
  const width = (n: number) =>
    `${Math.min(100, (n / registered.value) * 100).toFixed(1)}%`;
  const bars = [
    {
      key: "registered",
      label: t("countyView.decisions.ballot.registered"),
      value: registered.value,
      tone: "bg-content-dim/40",
    },
    ...(stake.ballots
      ? [
          {
            key: "voted",
            label: t("countyView.decisions.ballot.voted", {
              election: stake.ballots.vintage,
            }),
            value: stake.ballots.value,
            tone: "bg-content-dim",
          },
        ]
      : []),
    {
      key: "signatures",
      label: t("countyView.decisions.ballot.needed"),
      value: stake.signatures,
      tone: "bg-content",
    },
  ];
  return (
    <>
      <ul className="space-y-3" data-testid="electorate">
        {bars.map((bar) => (
          <li key={bar.key} className="space-y-1 text-sm">
            <div className="flex justify-between gap-3">
              <span className="text-content">{bar.label}</span>
              <span className="tabular-nums text-content">
                {format(bar.value, "number")}
              </span>
            </div>
            <div
              aria-hidden="true"
              className="h-4 overflow-hidden rounded-sm bg-surface-sunk"
            >
              <div
                className={`h-full rounded-sm ${bar.tone}`}
                style={{ width: width(bar.value) }}
              />
            </div>
          </li>
        ))}
      </ul>
      {stake.oneIn !== null && (
        <p className="text-sm text-content-dim">
          {stake.perHundredVoted !== null && stake.ballots
            ? t("countyView.decisions.ballot.shareVoted", {
                oneIn: stake.oneIn,
                perHundred: stake.perHundredVoted,
                election: stake.ballots.vintage,
              })
            : t("countyView.decisions.ballot.share", { oneIn: stake.oneIn })}
        </p>
      )}
      {stake.oneIn !== null && (
        <p className="text-xs text-content-dim">
          {stake.perHundredVoted !== null
            ? t("countyView.decisions.ballot.workingVoted")
            : t("countyView.decisions.ballot.working")}
        </p>
      )}
    </>
  );
}

/**
 * The measures on the county's recent ballots (#1490), each linked to its
 * page, where its source is cited. Some are a city's or a district's, on the
 * same ballot, so they are the ballot's measures, not the county's alone.
 */
function RecentMeasures({
  ballots,
}: Readonly<{ ballots: CivicActivity["ballots"] }>) {
  const { t } = useTranslation("map");
  const { formatDate } = useDates();
  return (
    <div data-testid="recent-measures">
      <h3 className="text-sm font-semibold text-content">
        {t("countyView.decisions.recent")}
      </h3>
      {ballots.map((ballot) => (
        <div key={ballot.electionDate} className="mt-2 text-sm">
          <p className="text-content-dim">
            {t("countyView.figures.ballot", {
              date: formatDate(ballot.electionDate),
              count: ballot.measures.length,
            })}
          </p>
          <MeasureLinks measures={ballot.measures} />
        </div>
      ))}
    </div>
  );
}
