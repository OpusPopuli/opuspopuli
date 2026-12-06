"use client";

import { useId, useMemo, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import type { CountyStatistic } from "@/lib/graphql/counties";
import {
  comparable,
  fromCensusApi,
  marginWorthShowing,
  themesOf,
  type FigureFormat,
  type ThemeFigure,
  type ThemeGroup,
} from "@/lib/region/county-themes";
import { stateOfCounty } from "@/lib/region/state-fips";
import { retrievedOn, SourceLink } from "@/components/map/ShapeSources";

/** Where the themes become a grid of cards rather than collapsed sections. */
const WIDE = "(min-width: 1000px)";

/** The theme a phone shows open: who decides, first (plan Q4). */
const OPEN_FIRST = "power";

/**
 * Whether the screen is wide. Read on the client only: the county page
 * renders after its reads finish, in the browser, so the first paint already
 * has the right layout and nothing moves (#1111).
 */
function useWide(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const query = window.matchMedia(WIDE);
      query.addEventListener("change", onChange);
      return () => query.removeEventListener("change", onChange);
    },
    () => window.matchMedia(WIDE).matches,
    () => false,
  );
}

/**
 * A figure's value as a reader reads it. The figures are American, so
 * money and grouping follow US conventions in either language ($104,674,
 * not 104.674 US$), with the reader's language for the words.
 */
function useFormat(): (value: number, format: FigureFormat) => string {
  const { i18n } = useTranslation("map");
  return useMemo(() => {
    const locale = i18n.language.startsWith("es") ? "es-US" : "en-US";
    const formats: Record<FigureFormat, Intl.NumberFormat> = {
      percent: new Intl.NumberFormat(locale, {
        style: "percent",
        maximumFractionDigits: 1,
      }),
      usd: new Intl.NumberFormat(locale, {
        style: "currency",
        currency: "USD",
        maximumFractionDigits: 0,
      }),
      usdCompact: new Intl.NumberFormat(locale, {
        style: "currency",
        currency: "USD",
        notation: "compact",
        maximumFractionDigits: 2,
      }),
      number: new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }),
      years: new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }),
    };
    return (value, format) =>
      formats[format].format(format === "percent" ? value / 100 : value);
  }, [i18n.language]);
}

/** The name of the state a county is in, in the reader's language, or null. */
function useStateName(countyFips: string): string | null {
  const { t, i18n } = useTranslation("common");
  const code = stateOfCounty(countyFips);
  if (!code || !i18n.exists(`common:states.${code}`)) return null;
  return t(`states.${code}`);
}

/**
 * "Know your county" (#1490): the county's sourced figures in themes, each
 * with why it matters, its state's value where that says something, and its
 * source one click away (§3). A theme appears only with at least one figure
 * for this county; with none at all, the section isn't rendered.
 */
export function KnowYourCounty({
  statistics,
  countyName,
  countyFips,
  failed = false,
}: Readonly<{
  statistics: readonly CountyStatistic[];
  countyName: string;
  countyFips: string;
  /** The figures couldn't be read: said, rather than shown as none. */
  failed?: boolean;
}>) {
  const { t } = useTranslation("map");
  const wide = useWide();
  const stateName = useStateName(countyFips);
  const themes = themesOf(statistics);
  if (failed) {
    return (
      <section aria-labelledby="county-know">
        <h2 id="county-know" className="font-serif text-xl text-content">
          {t("countyView.know.title")}
        </h2>
        <p role="status" className="mt-3 text-sm text-content-dim">
          {t("countyView.know.failed")}
        </p>
      </section>
    );
  }
  if (themes.length === 0) return null;
  // The notice goes with the Census figures actually shown.
  const census = themes
    .flatMap((group) => group.figures)
    .some((figure) => fromCensusApi(figure.statistic));

  return (
    <section aria-labelledby="county-know">
      <h2 id="county-know" className="font-serif text-xl text-content">
        {t("countyView.know.title")}
      </h2>
      <p className="mt-1 text-sm text-content-dim">
        {t("countyView.know.lead", { name: countyName })}
      </p>
      <div
        className={
          wide ? "mt-6 grid grid-cols-3 gap-8" : "mt-4 divide-y divide-line"
        }
      >
        {themes.map((group) =>
          wide ? (
            <ThemeCard key={group.theme} group={group} stateName={stateName} />
          ) : (
            <ThemeDisclosure
              key={group.theme}
              group={group}
              stateName={stateName}
            />
          ),
        )}
      </div>
      {census && (
        <p className="mt-6 text-xs text-content-dim">
          {t("countyView.know.censusNotice")}
        </p>
      )}
    </section>
  );
}

interface ThemeProps {
  readonly group: ThemeGroup;
  readonly stateName: string | null;
}

/** A theme as a card, on a wide screen. */
function ThemeCard({ group, stateName }: ThemeProps) {
  const { t } = useTranslation("map");
  return (
    <div data-theme={group.theme}>
      <h3 className="font-serif text-lg text-content">
        {t(`countyView.know.themes.${group.theme}.name`)}
      </h3>
      <p className="text-sm text-content-dim">
        {t(`countyView.know.themes.${group.theme}.teaser`)}
      </p>
      <Figures group={group} stateName={stateName} />
    </div>
  );
}

/**
 * A theme as a collapsed section, on a phone: the WAI-ARIA disclosure
 * pattern, a button inside the h3, so the theme stays in a screen reader's
 * heading list (a heading inside `<summary>` is flattened by some) and the
 * button's name is the theme alone. Power is open to start (plan Q4).
 */
function ThemeDisclosure({ group, stateName }: ThemeProps) {
  const { t } = useTranslation("map");
  const [open, setOpen] = useState(group.theme === OPEN_FIRST);
  const panel = useId();
  return (
    <div data-theme={group.theme} className="py-3">
      <h3 className="font-serif text-lg text-content">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panel}
          onClick={() => setOpen((was) => !was)}
          className="flex w-full items-baseline gap-2 text-left"
        >
          <span
            aria-hidden="true"
            className={`inline-block text-content-dim transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`}
          >
            ›
          </span>
          {t(`countyView.know.themes.${group.theme}.name`)}
        </button>
      </h3>
      <p className="text-sm text-content-dim">
        {t(`countyView.know.themes.${group.theme}.teaser`)}
      </p>
      <div id={panel} hidden={!open}>
        <Figures group={group} stateName={stateName} />
      </div>
    </div>
  );
}

function Figures({ group, stateName }: ThemeProps) {
  return (
    <dl className="mt-3 space-y-5">
      {/* One figure per metric: the API returns each metric's latest
          vintage only, so the metric is a stable key. */}
      {group.figures.map((figure) => (
        <Figure key={figure.metric} figure={figure} stateName={stateName} />
      ))}
    </dl>
  );
}

/**
 * One figure: its value (with its margin of error when that changes what it
 * says), what it is, why it matters, its state's value, and its source.
 */
function Figure({
  figure,
  stateName,
}: Readonly<{ figure: ThemeFigure; stateName: string | null }>) {
  const { t } = useTranslation("map");
  const format = useFormat();
  const s = figure.statistic;
  const label = t(`countyView.know.figures.${figure.metric}.label`, {
    vintage: s.vintage,
  });
  const margin = marginWorthShowing(s)
    ? t("countyView.know.margin", {
        margin: format(s.marginOfError as number, figure.format),
      })
    : null;
  const compare =
    s.stateValue !== null && comparable(figure.format) && stateName !== null;
  return (
    <div data-metric={figure.metric}>
      <dt className="text-sm text-content">{label}</dt>
      <dd className="font-serif text-2xl tabular-nums text-content">
        {format(s.value, figure.format)}
        {margin && (
          <span className="ml-2 text-sm text-content-dim">{margin}</span>
        )}
      </dd>
      <dd className="text-sm text-content-dim">
        {t(`countyView.know.figures.${figure.metric}.why`)}
      </dd>
      {compare && (
        <dd className="text-sm text-content-dim">
          {t("countyView.know.state", {
            state: stateName,
            value: format(s.stateValue as number, figure.format),
          })}
        </dd>
      )}
      <dd className="text-xs text-content-dim">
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
            {t("countyView.know.sourceFor", { figure: label })}
          </span>
        </SourceLink>
        {", "}
        {t("countyView.know.provenance", {
          vintage: s.vintage,
          date: retrievedOn(s.retrievedAt),
        })}
      </dd>
    </div>
  );
}
