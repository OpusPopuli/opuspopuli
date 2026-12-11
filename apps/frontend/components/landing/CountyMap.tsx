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
import {
  boundsOf,
  rampFill,
  rampPosition,
  type RampBounds,
  type RampScale,
} from "@/lib/region/map-layers";

interface HoverState {
  county: CountyThreshold;
  x: number;
  y: number;
}

export interface CountyMapProps {
  counties: CountyThreshold[];
  /** The region's county outlines, built by the region sync (#1475). */
  shapes: RegionShapes;
  layer: MapLayer;
  selectedFips: string | null;
  /** Reports the county under the pointer, or null when the pointer leaves. */
  onHover?: (fips: string | null) => void;
  /** Skip the fill transition. Threaded in so the caller owns the media query. */
  reducedMotion?: boolean;
  /** Merged over the defaults, so a caller can re-size the frame. */
  className?: string;
}

/**
 * What the map shades by: each county's value, how values spread along the
 * ramp, and what the tooltip says about a county. The caller builds it from
 * the mode, so the map draws any figure the same way (#1576).
 */
export interface MapLayer {
  readonly values: ReadonlyMap<string, number>;
  readonly scale: RampScale;
  /** The tooltip's lines for a county; empty when it has no figure. */
  readonly describe: (county: CountyThreshold) => readonly string[];
}

/**
 * The statewide county map (#1498): SVG paths the region sync built, shaded
 * by each county's signature requirement. No map library and no geometry in
 * the bundle; neighbouring counties share each border exactly.
 */
export function CountyMap({
  counties,
  shapes,
  layer,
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
  const bounds = useMemo(
    () => boundsOf(Array.from(layer.values.values())),
    [layer],
  );

  const nf = useMemo(
    () => new Intl.NumberFormat(i18n.language),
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
              fill={rampFill(countyPosition(shape, layer, bounds))}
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
            <TooltipLines lines={layer.describe(hover.county)} />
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
  layer: MapLayer,
  bounds: RampBounds,
): number | null {
  const value = shape.fipsCode ? layer.values.get(shape.fipsCode) : undefined;
  return rampPosition(value, layer.scale, bounds);
}

/** The figure first, in ink; anything after it as context. */
function TooltipLines({ lines }: Readonly<{ lines: readonly string[] }>) {
  const { t } = useTranslation("landing");
  if (lines.length === 0) {
    return (
      <div className="text-content-dim">{t("counties.layers.noFigure")}</div>
    );
  }
  const [first, ...rest] = lines;
  return (
    <>
      <div className="tabular-nums text-content">{first}</div>
      {rest.map((line) => (
        <div key={line} className="text-xs tabular-nums text-content-dim">
          {line}
        </div>
      ))}
    </>
  );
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
