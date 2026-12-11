"use client";

import {
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import { countyHref } from "@/lib/region/counties";
import { cn } from "@/lib/ui/cn";
import type { CountyThreshold } from "@/lib/graphql/counties";
import type { MapShape, RegionShapes } from "@/lib/shapes";
import { ShapeSources, distinctSources } from "@/components/map/ShapeSources";
import type { MapMode } from "./MapModeToggle";

interface HoverState {
  county: CountyThreshold;
  x: number;
  y: number;
}

export interface CountyMapProps {
  counties: CountyThreshold[];
  /** The region's county outlines, built by the region sync (#1475). */
  shapes: RegionShapes;
  mode: MapMode;
  selectedFips: string | null;
  /** Reports the county under the pointer, or null when the pointer leaves. */
  onHover?: (fips: string | null) => void;
  /** Skip the fill transition. Threaded in so the caller owns the media query. */
  reducedMotion?: boolean;
  /** Merged over the defaults, so a caller can re-size the frame. */
  className?: string;
}

/**
 * Position a county on its ramp, 0..1.
 *
 * `share` is linear: the values sit in a narrow band (3.28%-6.98% across all
 * 58), so a linear ramp uses the full colour range on the differences that
 * exist.
 *
 * `people` is logarithmic because raw counts span four orders of magnitude —
 * 62 signatures in Alpine against 238,923 in Los Angeles. Linear there renders
 * 55 of 58 counties as the same shade and says nothing.
 */
export function rampPosition(
  county: CountyThreshold,
  mode: MapMode,
  bounds: { min: number; max: number },
): number | null {
  const value =
    mode === "share" ? county.shareOfRegistered : county.signaturesRequired;
  if (value === null || value === undefined) return null;
  if (bounds.max === bounds.min) return 0.5;

  if (mode === "people") {
    const lo = Math.log10(Math.max(1, bounds.min));
    const hi = Math.log10(Math.max(1, bounds.max));
    return hi === lo ? 0.5 : (Math.log10(Math.max(1, value)) - lo) / (hi - lo);
  }
  return (value - bounds.min) / (bounds.max - bounds.min);
}

/**
 * A county's fill, mixed in CSS from the theme's ramp, so the map follows
 * light and dark without reading the stylesheet from script.
 *
 * A county with no figure stays unshaded rather than landing at the bottom
 * of the ramp, where it would read as "lowest" instead of "unknown".
 */
export function rampFill(position: number | null): string {
  if (position === null) return "var(--map-ramp-unshaded)";
  const share = Math.round(Math.min(1, Math.max(0, position)) * 100);
  return `color-mix(in srgb, var(--map-ramp-high) ${share}%, var(--map-ramp-low))`;
}

function useBounds(counties: CountyThreshold[], mode: MapMode) {
  return useMemo(() => {
    const values = counties
      .map((c) =>
        mode === "share" ? c.shareOfRegistered : c.signaturesRequired,
      )
      .filter((v): v is number => v !== null && v !== undefined);
    return values.length
      ? { min: Math.min(...values), max: Math.max(...values) }
      : { min: 0, max: 1 };
  }, [counties, mode]);
}

/**
 * The statewide county map (#1498): SVG paths the region sync built, shaded
 * by each county's signature requirement. No map library and no geometry in
 * the bundle; neighbouring counties share each border exactly.
 */
export function CountyMap({
  counties,
  shapes,
  mode,
  selectedFips,
  onHover,
  reducedMotion = false,
  className,
}: Readonly<CountyMapProps>) {
  const { t, i18n } = useTranslation("landing");
  const router = useRouter();
  // A plain click opens the county's page in place; a modified one (new
  // tab, new window) is left to the browser, as on any link.
  const open = (event: MouseEvent, fips: string) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey) return;
    if (event.shiftKey || event.altKey) return;
    event.preventDefault();
    router.push(countyHref(fips));
  };
  const frame = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<HoverState | null>(null);

  const byFips = useMemo(
    () => new Map(counties.map((c) => [c.fips, c])),
    [counties],
  );
  const bounds = useBounds(counties, mode);

  const nf = useMemo(
    () => new Intl.NumberFormat(i18n.language),
    [i18n.language],
  );
  const pf = useMemo(
    () =>
      new Intl.NumberFormat(i18n.language, {
        style: "percent",
        maximumFractionDigits: 2,
      }),
    [i18n.language],
  );

  // The selected county is drawn last, so its outline sits on top of its
  // neighbours' shared borders rather than under them.
  const ordered = useMemo(
    () =>
      [...shapes.shapes]
        .filter((s) => s.path !== "")
        .sort(
          (a, b) =>
            Number(a.fipsCode === selectedFips) -
            Number(b.fipsCode === selectedFips),
        ),
    [shapes.shapes, selectedFips],
  );

  const point = (event: PointerEvent, county: CountyThreshold) => {
    const rect = frame.current?.getBoundingClientRect();
    setHover({
      county,
      x: event.clientX - (rect?.left ?? 0),
      y: event.clientY - (rect?.top ?? 0),
    });
  };

  const leave = () => {
    setHover(null);
    onHover?.(null);
  };

  // A frame that isn't [x, y, w, h] can't be drawn; say nothing rather than
  // draw a broken picture.
  if (shapes.viewBox.length !== 4) return null;
  const [, , width, height] = shapes.viewBox;

  return (
    <div className={cn("w-full max-w-[440px]", className)}>
      <div ref={frame} className="relative">
        {/*
          A picture of the list below, so it is hidden from assistive
          technology; the list is the same information as real controls
          (WCAG 2.1.1).
        */}
        <svg
          viewBox={shapes.viewBox.join(" ")}
          aria-hidden="true"
          focusable="false"
          style={{ aspectRatio: `${width} / ${height}` }}
          className="block h-auto w-full"
          data-testid="county-map"
          onPointerLeave={leave}
        >
          {ordered.map((shape) => (
            <CountyPath
              key={shape.jurisdictionId}
              shape={shape}
              county={shape.fipsCode ? byFips.get(shape.fipsCode) : undefined}
              fill={rampFill(countyPosition(shape, byFips, mode, bounds))}
              selected={shape.fipsCode === selectedFips}
              reducedMotion={reducedMotion}
              onOpen={open}
              onEnter={(event, county) => {
                point(event, county);
                onHover?.(county.fips);
              }}
              onMove={point}
            />
          ))}
        </svg>

        {hover && (
          // Pointer-events off so the tooltip cannot sit between the cursor
          // and the county it describes, which would flicker it in and out.
          <div
            role="presentation"
            className="pointer-events-none absolute z-10 rounded border border-[var(--color-line)] bg-surface px-3 py-2 text-sm shadow-lg"
            style={{ left: hover.x + 12, top: hover.y + 12 }}
          >
            <div className="font-semibold text-content">
              {hover.county.name}
            </div>
            <div className="tabular-nums text-content">
              {nf.format(hover.county.signaturesRequired)}{" "}
              <span className="text-content-dim">
                {t("counties.rail.signaturesRequired").toLowerCase()}
              </span>
            </div>
            {hover.county.shareOfRegistered !== null && (
              <div className="text-xs text-content-dim">
                {pf.format(hover.county.shareOfRegistered)}{" "}
                {t("counties.rail.shareOfRegistered").toLowerCase()}
              </div>
            )}
            <div className="mt-1 text-xs text-content-dim">
              {t("counties.rail.clickToOpen")}
            </div>
          </div>
        )}
      </div>

      <div className="mt-2 text-xs text-content-dim">
        <ShapeSources sources={distinctSources(shapes.shapes)} />
      </div>

      {/* Visually hidden rather than absent: display:none or aria-hidden
          would take it out of the accessibility tree too. */}
      <ul className="sr-only">
        {counties.map((county) => (
          <li key={county.fips}>
            {/* Each county's own page (#1477), as clicking its shape opens. */}
            <Link
              href={countyHref(county.fips)}
              prefetch={false}
              aria-current={county.fips === selectedFips ? "true" : undefined}
            >
              {t("counties.rail.cheapestNeighborValue", {
                name: county.name,
                count: nf.format(county.signaturesRequired),
              })}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

function countyPosition(
  shape: MapShape,
  byFips: Map<string, CountyThreshold>,
  mode: MapMode,
  bounds: { min: number; max: number },
): number | null {
  const county = shape.fipsCode ? byFips.get(shape.fipsCode) : undefined;
  return county ? rampPosition(county, mode, bounds) : null;
}

function CountyPath({
  shape,
  county,
  fill,
  selected,
  reducedMotion,
  onOpen,
  onEnter,
  onMove,
}: Readonly<{
  shape: MapShape;
  county: CountyThreshold | undefined;
  fill: string;
  selected: boolean;
  reducedMotion: boolean;
  onOpen: (event: MouseEvent, fips: string) => void;
  onEnter: (event: PointerEvent, county: CountyThreshold) => void;
  onMove: (event: PointerEvent, county: CountyThreshold) => void;
}>) {
  const drawn = (
    <path
      d={shape.path}
      data-fips={shape.fipsCode ?? undefined}
      data-selected={selected || undefined}
      // Hairlines in the page colour, so counties separate without a border
      // being drawn around the state; the chosen county is outlined in ink.
      style={{
        fill,
        stroke: selected ? "var(--color-content)" : "var(--color-surface)",
        strokeWidth: selected ? 2 : 0.75,
        // prefers-reduced-motion: the colour cross-fade is decorative.
        transition: reducedMotion ? undefined : "fill 300ms ease",
      }}
      vectorEffect="non-scaling-stroke"
      strokeLinejoin="round"
      className={cn(county && "cursor-pointer hover:brightness-95")}
      onPointerEnter={county ? (e) => onEnter(e, county) : undefined}
      onPointerMove={county ? (e) => onMove(e, county) : undefined}
    />
  );
  if (!county) return drawn;
  // A link to the county's page: a click opens it in place, and a new tab
  // opens as any link would. Out of the tab order, as the drawing is hidden
  // from assistive technology: the list under the map is the same links.
  return (
    <a
      href={countyHref(county.fips)}
      tabIndex={-1}
      onClick={(event) => onOpen(event, county.fips)}
    >
      {drawn}
    </a>
  );
}
