"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/lib/auth-context";
import { useHydrated, usePrefersReducedMotion } from "@/lib/hooks";
import { buttonVariants } from "@/components/ui/Button";
import {
  GET_COUNTY_THRESHOLDS,
  type CountyThreshold,
  type CountyThresholdsData,
} from "@/lib/graphql/counties";
import type { RegionShapes } from "@/lib/shapes";
import { useRegionShapesFile } from "@/lib/shapes/use-shape-file";
import { CountyMap } from "./CountyMap";
import { CountyRail } from "./CountyRail";
import { MapModeToggle, type MapMode } from "./MapModeToggle";
import { useMapLayer, type MapLayerState } from "./useMapLayer";
import { isStatisticMode } from "@/lib/region/map-layers";
import { SourceLink } from "@/components/map/ShapeSources";
import { useFreshQuery } from "@/lib/use-fresh-query";
import { defaultCountyOf } from "@/lib/region/default-county";
import {
  NO_RULES,
  denominatorWords,
  percent,
  type InitiativeRules,
} from "@/lib/region/initiative";

const CYCLE_MS = 5000;

/**
 * The landing hero: the claim and the map on the left, one county's ledger and
 * the way in on the right.
 *
 * Public records only. Nothing here reads user, signup or activation data
 * (#1105 criterion 9) beyond whether a session exists, which decides only
 * whether the map tours and which way the button points.
 */
export function CountyHero({
  shapes: serverShapes = null,
  rules = NO_RULES,
}: Readonly<{
  /** The county outlines, read on the server (app/page.tsx). */
  shapes?: RegionShapes | null;
  /** The region's initiative rules, read on the server (#1559). */
  rules?: InitiativeRules;
}>) {
  const { t, i18n } = useTranslation("landing");
  const law = rules.county;
  const { isAuthenticated, isLoading: authLoading } = useAuth();
  const reducedMotion = usePrefersReducedMotion();
  const hydrated = useHydrated();
  const [mode, setMode] = useState<MapMode>("share");
  // Null until the reader chooses: until then, the landing county.
  const [selectedFips, setSelectedFips] = useState<string | null>(null);
  const [hoveredFips, setHoveredFips] = useState<string | null>(null);
  const [touring, setTouring] = useState(true);

  const { data, error } = useFreshQuery<CountyThresholdsData>(
    GET_COUNTY_THRESHOLDS,
  );
  // Read again in the browser only when the server's read failed.
  const browserShapes = useRegionShapesFile("COUNTY", serverShapes !== null);
  const shapes = serverShapes ?? browserShapes;
  const counties = useMemo(
    () => data?.countyThresholds ?? [],
    [data?.countyThresholds],
  );
  // Where a reader who does nothing lands: the operator's choice, or the
  // region's first county (#1561).
  const landing = useMemo(() => defaultCountyOf(counties) ?? "", [counties]);
  const mapLayer = useMapLayer(mode, counties);
  const current = selectedFips ?? landing;

  // Hover previews without committing, so the pointer can wander the map and
  // the panel keeps up without the reader losing the county they chose.
  const shown = useMemo(
    () => pickShown(counties, hoveredFips ?? current),
    [counties, hoveredFips, current],
  );

  const choose = useCallback((fips: string) => {
    // A reader who has picked a county is done being toured.
    setTouring(false);
    setSelectedFips(fips);
  }, []);

  useCountyTour({
    fipsList: counties.map((c) => c.fips),
    startFips: landing,
    // A signed-in reader has a county of their own and does not need to be
    // shown other people's. Held until the session resolves, so a signed-in
    // reader never sees one hop of a tour that should not have started.
    enabled: touring && !authLoading && !isAuthenticated && !reducedMotion,
    paused: hoveredFips !== null,
    onAdvance: setSelectedFips,
  });

  // The map and the ledger are the only things that need the query. The
  // headline, the argument and the way in are not: when the region service is
  // unreachable this page still has to say what it is and let someone sign up.
  // An empty map, though, would read as "no counties qualify", so that half
  // says nothing rather than something false.
  //
  // Gated on `hydrated` as well: Apollo persists its cache to IndexedDB, so a
  // returning visitor's FIRST client render already has counties while the
  // server's render had none. Without this the server renders the citation as
  // this column's first child and the client renders the map's Suspense
  // boundary, and React discards the whole hero and re-renders it.
  const hasData = hydrated && !error && counties.length > 0;
  // The outlines need none of that: they are in the server's HTML, drawn
  // unshaded until the figures arrive and shade them in (#1111). Shading
  // from `counties` before `hydrated` would recreate the mismatch above.
  const showMap = shapes !== null && !error;

  return (
    <section
      className="mx-auto max-w-6xl px-6 pb-16 pt-10 sm:px-8"
      aria-labelledby="counties-heading"
    >
      <div className="grid items-start gap-x-14 gap-y-7 lg:grid-cols-[minmax(0,1fr)_360px] lg:[grid-template-areas:'text_._''map_panel']">
        <div className="lg:[grid-area:text]">
          {/* The law the figures are computed under, as the region cites it
              (#1559). Held at its height without one, so nothing moves. */}
          <p className="min-h-[1rem] text-xs font-semibold uppercase tracking-[0.14em] text-content-dim">
            {law?.citation}
          </p>
          <h1
            id="counties-heading"
            className="mt-3 text-balance font-serif text-[2.1rem] leading-[1.12] text-content sm:text-5xl lg:whitespace-nowrap"
          >
            {t("counties.heading")}
          </h1>
          <p className="mt-4 max-w-[58ch] text-lg leading-relaxed text-content-dim">
            {law
              ? t("counties.intro", {
                  citation: law.citation,
                  share: percent(law.share, i18n.language),
                  denominator: denominatorWords(t, law.denominator),
                })
              : t("counties.introPlain")}
          </p>
          <p className="mt-5 text-content-dim">{t("counties.prompt")}</p>
        </div>

        <div className="lg:[grid-area:map]">
          {showMap && (
            <CountyMap
              counties={hasData ? counties : NO_COUNTIES}
              shapes={shapes}
              layer={mapLayer.layer}
              selectedFips={hoveredFips ?? current}
              onHover={setHoveredFips}
              reducedMotion={reducedMotion}
            />
          )}
          {hasData && (
            <div className="mt-4 flex max-w-[440px] flex-wrap items-center justify-between gap-4">
              <MapModeToggle value={mode} onChange={setMode} />
              <Legend mode={mode} />
            </div>
          )}
          {hasData && <LayerCaption mode={mode} state={mapLayer} />}
          {/* Below the map, not above it: the shapes make the claim, and this
              names it. Reading the attribution first asks for agreement before
              showing the reader anything to agree with. */}
          <p className="mt-5 max-w-[58ch] text-sm italic text-content-dim">
            {t("counties.citeMosca")}
          </p>
        </div>

        <div className="flex flex-col gap-8 lg:[grid-area:panel]">
          <HeroCta signedIn={isAuthenticated} loading={authLoading} />
          {hasData && shown && (
            <CountyRail
              county={shown}
              countyCount={counties.length}
              mapFigure={
                isStatisticMode(mode) && mapLayer.statistic
                  ? {
                      label: t(`counties.layers.${mode}`),
                      value: mapLayer.figureOf(shown.fips),
                      vintage: mapLayer.statistic.vintage,
                    }
                  : null
              }
              onSelectFips={choose}
            />
          )}
        </div>
      </div>
    </section>
  );
}

/** Stable, so the map's memoised lookups survive re-renders mid-load. */
const NO_COUNTIES: CountyThreshold[] = [];

/** Falls back to the first county so the panel is never empty mid-load. */
function pickShown(
  counties: readonly CountyThreshold[],
  fips: string,
): CountyThreshold | null {
  return counties.find((c) => c.fips === fips) ?? counties[0] ?? null;
}

/**
 * One way in, sized to the panel. A reader who already has an account is sent
 * to their briefing instead of being asked to make a second one.
 *
 * The placeholder matters: `isAuthenticated` is false until the session
 * resolves, so rendering straight through would show a signed-in reader
 * "create an account" and then swap it out from under them.
 */
function HeroCta({
  signedIn,
  loading,
}: {
  signedIn: boolean;
  loading: boolean;
}) {
  const { t } = useTranslation("landing");

  if (loading) {
    return (
      <div
        className="h-12 w-full animate-pulse rounded-lg bg-surface-sunk"
        aria-hidden="true"
      />
    );
  }

  // Explore is open to everyone (#1456). One gold action per reader: the
  // briefing for someone who has one, the civic record for everyone else.
  if (signedIn) {
    return (
      <div className="flex flex-wrap gap-3">
        <Link
          href="/me/briefing"
          className={buttonVariants({ variant: "gold", size: "lg" })}
        >
          {t("counties.cta.briefing")}
        </Link>
        <Link
          href="/region"
          className={buttonVariants({ variant: "ghost", size: "lg" })}
        >
          {t("counties.cta.explore")}
        </Link>
      </div>
    );
  }

  return (
    <div>
      <Link
        href="/region"
        className={`${buttonVariants({ variant: "gold", size: "lg" })} w-full`}
      >
        {t("counties.cta.explore")}
      </Link>
      <Link
        href="/register"
        className={`${buttonVariants({ variant: "ghost", size: "lg" })} mt-3 w-full`}
      >
        {t("counties.cta.getBriefing")}
      </Link>
      <p className="mt-3 text-sm text-content-dim">
        {t("counties.cta.briefingNote")} {t("counties.cta.haveAccount")}{" "}
        <Link href="/login">{t("counties.cta.signIn")}</Link>
      </p>
    </div>
  );
}

/**
 * What the shading means in this mode, and where the figure comes from:
 * said in words, since colour alone says neither (WCAG 1.4.1), and announced
 * when the mode changes.
 */
function LayerCaption({
  mode,
  state,
}: Readonly<{ mode: MapMode; state: MapLayerState }>) {
  const { t } = useTranslation("landing");
  const { statistic } = state;
  return (
    <p
      aria-live="polite"
      className="mt-3 max-w-[440px] text-sm text-content-dim"
      data-testid="map-layer-caption"
    >
      {t(`counties.modes.${mode}Hint`)}
      {state.failed && <> {t("counties.layers.failed")}</>}
      {statistic && (
        <>
          {" "}
          {t("counties.layers.vintage", { vintage: statistic.vintage })}{" "}
          {/* Linked only over https, as every source is (§3). */}
          <SourceLink
            source={{
              name: statistic.sourceName,
              url: statistic.sourceUrl,
              retrievedAt: statistic.retrievedAt,
            }}
          >
            {statistic.sourceName}
            <span className="sr-only"> {t("counties.layers.newTab")}</span>
          </SourceLink>
        </>
      )}
    </p>
  );
}

function Legend({ mode }: Readonly<{ mode: MapMode }>) {
  const { t } = useTranslation("landing");
  // Signatures are fewer or more; a figure is lower or higher.
  const words = isStatisticMode(mode)
    ? (["rampLowFigure", "rampHighFigure"] as const)
    : (["rampLow", "rampHigh"] as const);
  return (
    <p className="flex items-center gap-2.5 text-xs text-content-dim">
      <span>{t(`counties.modes.${words[0]}`)}</span>
      <span
        aria-hidden="true"
        className="h-2 w-[104px] rounded-[1px] bg-[linear-gradient(90deg,var(--map-ramp-low),var(--map-ramp-high))]"
      />
      <span>{t(`counties.modes.${words[1]}`)}</span>
    </p>
  );
}

/**
 * Walk a shuffled route through the counties so a reader who does nothing
 * still sees the range.
 *
 * Shuffled rather than random: random repeats, and three tiny counties in a
 * row teaches nothing. Suspended while the pointer is over the map, because
 * nothing should move the figure out from under someone reading it, and
 * suspended for a hidden tab so a background page is not animating.
 *
 * The route is rotated to begin at `startFips`, the county already on screen,
 * so the first hop always lands somewhere new. Shuffling alone would sometimes
 * "advance" to the county the reader is already looking at, which reads as the
 * tour being broken.
 */
function useCountyTour({
  fipsList,
  startFips,
  enabled,
  paused,
  onAdvance,
}: {
  fipsList: readonly string[];
  startFips: string;
  enabled: boolean;
  paused: boolean;
  onAdvance: (fips: string) => void;
}) {
  // The interval reads these rather than closing over them, so hovering a
  // county does not tear down and restart the timer (which would silently
  // reset the 5s clock on every pointer move). Synced in an effect, not during
  // render: a timer is a macrotask, so it cannot fire before the effect runs.
  const pausedRef = useRef(paused);
  const advanceRef = useRef(onAdvance);
  useEffect(() => {
    pausedRef.current = paused;
    advanceRef.current = onAdvance;
  }, [paused, onAdvance]);

  // Keyed on the joined contents, not the array identity: `counties.map(...)`
  // builds a fresh array every render, and a shuffle keyed on that would
  // re-order the route on each one, restarting the tour forever.
  const key = fipsList.join(",");
  const route = useMemo(
    () => rotateTo(shuffle(key ? key.split(",") : []), startFips),
    [key, startFips],
  );

  useEffect(() => {
    if (!enabled || route.length === 0) return;

    let i = 0;
    const id = window.setInterval(() => {
      if (pausedRef.current || document.hidden) return;
      i = (i + 1) % route.length;
      advanceRef.current(route[i]);
    }, CYCLE_MS);
    return () => window.clearInterval(id);
  }, [enabled, route]);
}

/** Rotates the route so it opens on `first`, leaving the cycle order intact. */
function rotateTo(route: string[], first: string): string[] {
  const at = route.indexOf(first);
  return at <= 0 ? route : [...route.slice(at), ...route.slice(0, at)];
}

function shuffle(items: string[]): string[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
