"use client";

import { useMemo, useSyncExternalStore } from "react";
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
import { SourceLink } from "@/components/map/ShapeSources";

/** Where the themes become a grid of cards rather than collapsed sections. */
const WIDE = "(min-width: 1000px)";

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

/** A figure's value as a reader reads it, in their language. */
function useFormat(): (value: number, format: FigureFormat) => string {
  const { i18n } = useTranslation("map");
  return useMemo(() => {
    const lang = i18n.language;
    const formats: Record<FigureFormat, Intl.NumberFormat> = {
      percent: new Intl.NumberFormat(lang, {
        style: "percent",
        maximumFractionDigits: 1,
      }),
      usd: new Intl.NumberFormat(lang, {
        style: "currency",
        currency: "USD",
        maximumFractionDigits: 0,
      }),
      usdCompact: new Intl.NumberFormat(lang, {
        style: "currency",
        currency: "USD",
        notation: "compact",
        maximumFractionDigits: 2,
      }),
      number: new Intl.NumberFormat(lang, { maximumFractionDigits: 0 }),
      years: new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }),
    };
    return (value, format) =>
      formats[format].format(format === "percent" ? value / 100 : value);
  }, [i18n.language]);
}

/**
 * "Know your county" (#1490): the county's sourced figures in themes, each
 * with why it matters, the state's value where given, and its source one
 * click away (§3). A theme appears only with at least one figure for this
 * county; with none at all, the section isn't rendered.
 */
export function KnowYourCounty({
  statistics,
  countyName,
  failed = false,
}: Readonly<{
  statistics: readonly CountyStatistic[];
  countyName: string;
  /** The figures couldn't be read: said, rather than shown as none. */
  failed?: boolean;
}>) {
  const { t } = useTranslation("map");
  const wide = useWide();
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
  const census = statistics.some(fromCensusApi);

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
            <ThemeCard key={group.theme} group={group} />
          ) : (
            <ThemeDisclosure key={group.theme} group={group} />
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

/** A theme as a card, on a wide screen. */
function ThemeCard({ group }: Readonly<{ group: ThemeGroup }>) {
  const { t } = useTranslation("map");
  const id = `county-know-${group.theme}`;
  return (
    <section aria-labelledby={id} data-theme={group.theme}>
      <h3 id={id} className="font-serif text-lg text-content">
        {t(`countyView.know.themes.${group.theme}.name`)}
      </h3>
      <p className="text-sm text-content-dim">
        {t(`countyView.know.themes.${group.theme}.teaser`)}
      </p>
      <Figures group={group} />
    </section>
  );
}

/** A theme as a collapsed section, on a phone. */
function ThemeDisclosure({ group }: Readonly<{ group: ThemeGroup }>) {
  const { t } = useTranslation("map");
  return (
    <details data-theme={group.theme} className="group py-3">
      <summary className="cursor-pointer list-none">
        {/* The marker is removed, so a chevron says it opens; a screen
            reader already hears the disclosure and its state. */}
        <span
          aria-hidden="true"
          className="mr-2 inline-block text-content-dim transition-transform group-open:rotate-90 motion-reduce:transition-none"
        >
          ›
        </span>
        <h3 className="inline font-serif text-lg text-content">
          {t(`countyView.know.themes.${group.theme}.name`)}
        </h3>
        <span className="block text-sm text-content-dim">
          {t(`countyView.know.themes.${group.theme}.teaser`)}
        </span>
      </summary>
      <Figures group={group} />
    </details>
  );
}

function Figures({ group }: Readonly<{ group: ThemeGroup }>) {
  return (
    <dl className="mt-3 space-y-5">
      {group.figures.map((figure) => (
        <Figure key={figure.metric} figure={figure} />
      ))}
    </dl>
  );
}

/**
 * One figure: its value (with its margin of error when that changes what it
 * says), what it is, why it matters, the state's value, and its source.
 */
function Figure({ figure }: Readonly<{ figure: ThemeFigure }>) {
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
      {s.stateValue !== null && comparable(figure.format) && (
        <dd className="text-sm text-content-dim">
          {t("countyView.know.state", {
            value: format(s.stateValue, figure.format),
          })}
        </dd>
      )}
      <dd className="text-xs text-content-dim">
        <SourceLink
          source={{ name: s.sourceName, url: s.sourceUrl, retrievedAt: "" }}
        >
          {s.sourceName}
          <span className="sr-only">
            {" "}
            {t("preview.sourceFor", { figure: label })}
          </span>
        </SourceLink>
        {", "}
        {s.vintage}
      </dd>
    </div>
  );
}
