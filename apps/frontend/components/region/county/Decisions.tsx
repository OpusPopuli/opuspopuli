"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { CountyStatistic, CountyThreshold } from "@/lib/graphql/counties";
import type { Representative } from "@/lib/graphql/region";
import {
  ballotStakeOf,
  moneyStakeOf,
  type BallotStake,
  type MoneySplit,
  type MoneyStake,
} from "@/lib/region/county-decisions";
import { SourceLink } from "@/components/map/ShapeSources";
import { buttonVariants } from "@/components/ui/Button";
import { cn } from "@/lib/ui/cn";
import { useDates } from "@/lib/use-dates";
import { SavedCopyNote } from "@/components/region/SavedCopyNote";
import { LawNote } from "./CountySections";
import { useFigureFormat } from "./useFigureFormat";

/** The reader, as the moves need them. */
export interface DecisionReader {
  /** Is this the reader's own county? Moves are only for it. */
  readonly isHome: boolean;
  /** Their own supervisor, when their district resolved to one seat. */
  readonly ownSeat: Representative | null;
  /**
   * Without a seat of their own, the board's contacts are listed in the Act
   * band (`#county-act`): the money move points there only when they are.
   */
  readonly boardContacts: boolean;
  /** Where their own county's page is, when they have one elsewhere. */
  readonly homeHref: string | null;
}

/**
 * The county's decisions (#1553, plan R8): each the board's to make, with
 * the figures that make it matter and what the reader can do about it. A
 * decision is shown only with a sourced stake (§3).
 */
export function Decisions({
  county,
  statistics,
  thresholdsSaved = false,
  reader,
}: Readonly<{
  county: CountyThreshold;
  statistics: readonly CountyStatistic[];
  /** The county's threshold is the device's saved copy (#1551). */
  thresholdsSaved?: boolean;
  reader: DecisionReader;
}>) {
  const money = moneyStakeOf(statistics);
  const ballot = ballotStakeOf(county, statistics);
  return (
    <div className="divide-y divide-line border-t border-line">
      {money && <MoneyDecision stake={money} reader={reader} />}
      <BallotDecision
        stake={ballot}
        county={county}
        saved={thresholdsSaved}
        reader={reader}
      />
    </div>
  );
}

/**
 * One decision, as a row: the decision and when it is made, the stake, and
 * the reader's move. Stacked on a phone, in that order.
 */
function DecisionRow({
  id,
  eyebrow,
  title,
  saved = false,
  when,
  lead,
  stake,
  move,
}: Readonly<{
  id: string;
  eyebrow: string;
  title: string;
  /** Its figures are the device's saved copy: the check failed (#1551). */
  saved?: boolean;
  /** When the decision is made; only with a source (R4). */
  when?: string;
  lead: ReactNode;
  stake: ReactNode;
  move: ReactNode;
}>) {
  return (
    <section
      aria-labelledby={id}
      data-decision={id}
      className="grid gap-6 py-10 min-[1000px]:grid-cols-[minmax(0,0.9fr)_minmax(0,1.5fr)_minmax(0,0.95fr)] min-[1000px]:gap-10"
    >
      <div className="space-y-3">
        <p className="text-xs font-semibold uppercase tracking-wider text-content-dim">
          {eyebrow}
        </p>
        <h2 id={id} className="font-serif text-2xl text-content">
          {title}
        </h2>
        {saved && <SavedCopyNote />}
        {when && (
          <p className="inline-flex items-center gap-2 rounded-full border border-line bg-surface-sunk px-3 py-1 text-sm font-semibold text-content">
            <span
              aria-hidden="true"
              className="inline-block h-2 w-2 rounded-full border border-content bg-accent"
            />
            {when}
          </p>
        )}
        <div className="space-y-2 text-sm text-content-dim">{lead}</div>
      </div>
      <div className="space-y-4">{stake}</div>
      <div>{move}</div>
    </section>
  );
}

/** The reader's move: one action, with a rough effort, for their county. */
function Move({
  title,
  body,
  effort,
  children,
}: Readonly<{
  title: string;
  body: string;
  effort: string;
  children: ReactNode;
}>) {
  const { t } = useTranslation("map");
  return (
    <div className="space-y-3 rounded-xl border-2 border-content bg-surface p-5">
      <p className="text-xs font-semibold uppercase tracking-wider text-content">
        {t("countyView.decisions.yourMove")}
      </p>
      <h3 className="text-lg font-bold text-content">{title}</h3>
      <p className="text-sm text-content-dim">{body}</p>
      <p className="text-xs font-semibold text-content-dim">{effort}</p>
      <div className="flex flex-wrap gap-3">{children}</div>
    </div>
  );
}

/**
 * In another county, the moves stay with the reader's own (as the Act band
 * does): one line in their place, pointing home.
 */
function VisitorMove({ reader }: Readonly<{ reader: DecisionReader }>) {
  const { t } = useTranslation("map");
  return (
    <div className="space-y-2 rounded-xl border border-line p-5 text-sm">
      <p className="font-semibold text-content">
        {t("countyView.decisions.visitor.title")}
      </p>
      <p className="text-content-dim">
        {t("countyView.decisions.visitor.body")}
      </p>
      <Link
        href={reader.homeHref ?? "/region/where"}
        prefetch={false}
        className="inline-block underline underline-offset-2"
      >
        {reader.homeHref
          ? t("countyView.decisions.visitor.goHome")
          : t("countyView.decisions.visitor.where")}
      </Link>
    </div>
  );
}

// Links styled as the house buttons, tall enough to tap (WCAG 2.5.8).
const PRIMARY = cn(buttonVariants({ variant: "gold" }), "min-h-11");

/**
 * Where a figure, or several, came from. A source that publishes its figures
 * as several tables (a total in one, its breakdown in another) is named once,
 * with each further table linked beside it, so every figure keeps its link.
 */
function Sources({
  figures,
}: Readonly<{ figures: readonly CountyStatistic[] }>) {
  const { t } = useTranslation("map");
  const { retrievedOn } = useDates();
  const groups = new Map<string, CountyStatistic[]>();
  for (const f of figures) {
    const key = `${f.sourceName}|${f.vintage}`;
    const group = groups.get(key) ?? [];
    if (!group.some((g) => g.sourceUrl === f.sourceUrl)) group.push(f);
    groups.set(key, group);
  }
  return (
    <p className="text-xs text-content-dim">
      {Array.from(groups.entries()).map(([key, [first, ...more]], i) => (
        <span key={key}>
          {i > 0 && "; "}
          <SourceLink
            source={{
              name: first.sourceName,
              url: first.sourceUrl,
              retrievedAt: first.retrievedAt,
            }}
          >
            {first.sourceName}
          </SourceLink>
          {more.map((table, n) => (
            <span key={table.sourceUrl}>
              {" ("}
              <SourceLink
                source={{
                  name: first.sourceName,
                  url: table.sourceUrl,
                  retrievedAt: table.retrievedAt,
                }}
              >
                {t("countyView.decisions.table", { n: n + 2 })}
              </SourceLink>
              {")"}
            </span>
          ))}
          {", "}
          {t("countyView.know.provenance", {
            vintage: first.vintage,
            date: retrievedOn(first.retrievedAt),
          })}
        </span>
      ))}
    </p>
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
      : t(`countyView.know.areas.${area}`);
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
  if (!reader.isHome) return <VisitorMove reader={reader} />;
  if (!reader.ownSeat && !reader.boardContacts) return null;
  return (
    <Move
      title={t("countyView.decisions.money.move.title")}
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

/**
 * Who to write to: the reader's own supervisor when their district resolved
 * to one seat, otherwise the board, whose contacts the Act band lists (the
 * caller checks they are there).
 */
function SupervisorLink({ reader }: Readonly<{ reader: DecisionReader }>) {
  const { t } = useTranslation("map");
  if (reader.ownSeat) {
    return (
      <Link
        href={`/region/representatives/${encodeURIComponent(reader.ownSeat.id)}`}
        prefetch={false}
        className={PRIMARY}
      >
        {t("countyView.decisions.money.move.writeTo", {
          name: reader.ownSeat.name,
        })}
      </Link>
    );
  }
  return (
    <a href="#county-act" className={PRIMARY}>
      {t("countyView.decisions.money.move.writeBoard")}
    </a>
  );
}

/** What goes on the ballot (#1553): the signatures, against the electorate. */
function BallotDecision({
  stake,
  county,
  saved,
  reader,
}: Readonly<{
  stake: BallotStake;
  county: CountyThreshold;
  saved: boolean;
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
            {t("countyView.know.retrieved", {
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
