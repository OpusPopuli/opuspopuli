"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useGovernmentNames } from "@/lib/region/government-names";
import type { CountyStatistic } from "@/lib/graphql/counties";
import type { Representative } from "@/lib/graphql/region";
import { stateOfCounty } from "@/lib/region/state-fips";
import { SourceLink } from "@/components/map/ShapeSources";
import { buttonVariants } from "@/components/ui/Button";
import { cn } from "@/lib/ui/cn";
import { useDates } from "@/lib/use-dates";
import { SavedCopyNote } from "@/components/region/SavedCopyNote";

/*
 * The parts every decision row (#1553, plan R8) is built from: the row, the
 * reader's move, the figures' sources, and the drawings of a hundred.
 */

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
  /**
   * The next meeting (`#county-next-meeting`) quotes its agenda on how to
   * give public comment: the "be heard" move points there only when it does.
   */
  readonly commentOnPage: boolean;
}

/**
 * One decision, as a row: the decision and when it is made, the stake, and
 * the reader's move. Stacked on a phone, in that order.
 */
export function DecisionRow({
  id,
  eyebrow,
  title,
  saved = false,
  when,
  whenSource,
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
  /** Where the "when" comes from, cited beside it. */
  whenSource?: ReactNode;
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
        {when && whenSource && (
          <p className="text-xs text-content-dim">{whenSource}</p>
        )}
        <div className="space-y-2 text-sm text-content-dim">{lead}</div>
      </div>
      <div className="space-y-4">{stake}</div>
      <div>{move}</div>
    </section>
  );
}

/** The reader's move: one action, with a rough effort, for their county. */
export function Move({
  title,
  body,
  effort,
  children,
}: Readonly<{
  title: string;
  body: string;
  effort: string;
  children?: ReactNode;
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
      {children && <div className="flex flex-wrap gap-3">{children}</div>}
    </div>
  );
}

/**
 * In another county, the moves stay with the reader's own (as the Act band
 * does): one line in their place, pointing home.
 */
export function VisitorMove({ reader }: Readonly<{ reader: DecisionReader }>) {
  const { t } = useTranslation("map");
  const { boardMember } = useGovernmentNames();
  return (
    <div className="space-y-2 rounded-xl border border-line p-5 text-sm">
      <p className="font-semibold text-content">
        {t("countyView.decisions.visitor.title")}
      </p>
      <p className="text-content-dim">
        {t("countyView.decisions.visitor.body", { boardMember })}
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
export const PRIMARY = cn(buttonVariants({ variant: "gold" }), "min-h-11");

/**
 * Where a figure, or several, came from. A source that publishes its figures
 * as several tables (a total in one, its breakdown in another) is named once,
 * with each further table linked beside it, so every figure keeps its link.
 */
export function Sources({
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
          {t("countyView.figures.provenance", {
            vintage: first.vintage,
            date: retrievedOn(first.retrievedAt),
          })}
        </span>
      ))}
    </p>
  );
}

/**
 * Who to write to: the reader's own supervisor when their district resolved
 * to one seat, otherwise the board, whose contacts the Act band lists (the
 * caller checks they are there).
 */
export function SupervisorLink({
  reader,
}: Readonly<{ reader: DecisionReader }>) {
  const { t } = useTranslation("map");
  if (reader.ownSeat) {
    return (
      <Link
        href={`/region/representatives/${encodeURIComponent(reader.ownSeat.id)}`}
        prefetch={false}
        className={PRIMARY}
      >
        {t("countyView.decisions.writeTo", {
          name: reader.ownSeat.name,
        })}
      </Link>
    );
  }
  return (
    <a href="#county-act" className={PRIMARY}>
      {t("countyView.decisions.writeBoard")}
    </a>
  );
}

/** One part of a hundred, as the drawing and its legend show it. */
export interface HundredPart {
  readonly key: string;
  readonly label: string;
  /** Whole units of the hundred; the parts sum to 100. */
  readonly count: number;
  /** The figure the legend gives beside it, already written. */
  readonly figure?: string;
  readonly tone: string;
}

/**
 * A hundred squares, ten to a row, coloured part by part, with a legend in
 * words: the squares are hidden from a screen reader, which reads the
 * legend.
 */
export function Hundred({
  parts,
  testId,
}: Readonly<{ parts: readonly HundredPart[]; testId: string }>) {
  return (
    <div className="space-y-3">
      <div
        aria-hidden="true"
        className="grid max-w-56 grid-cols-10 gap-0.5"
        data-testid={`${testId}-squares`}
      >
        {parts.flatMap((part) =>
          Array.from({ length: part.count }, (_, i) => (
            <span
              key={`${part.key}-${i}`}
              className={`aspect-square rounded-[1px] ${part.tone}`}
            />
          )),
        )}
      </div>
      <ul className="space-y-1 text-sm" data-testid={testId}>
        {parts.map((part) => (
          <li key={part.key} className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className={`inline-block h-3 w-3 shrink-0 rounded-[1px] ${part.tone}`}
            />
            <span className="text-content">{part.label}</span>
            {part.figure && (
              <span className="ml-auto tabular-nums text-content-dim">
                {part.figure}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The name of the state a county is in, in the reader's language, or null. */
export function useStateName(countyFips: string): string | null {
  const { t, i18n } = useTranslation("common");
  const code = stateOfCounty(countyFips);
  if (!code || !i18n.exists(`common:states.${code}`)) return null;
  return t(`states.${code}`);
}
