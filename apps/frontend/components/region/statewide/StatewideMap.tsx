"use client";

import { useRef, type MouseEvent, type PointerEvent } from "react";
import type { MapShape, RegionShapes } from "@/lib/shapes";
import { ShapeSources, distinctSources } from "@/components/map/ShapeSources";
import { REGION_MAP_BOX } from "@/components/map/Shapes";

/**
 * Smaller than this on screen, a tap is too likely to have meant a
 * neighbour: WCAG 2.5.8's minimum target size, in CSS pixels.
 */
export const MIN_TAP_TARGET_PX = 24;

export interface StatewideMapProps {
  readonly shapes: RegionShapes;
  /** The county the card is showing, outlined on the map. */
  readonly activeFips: string | null;
  /** Show a county in the card without leaving the page. */
  readonly onPreview: (fips: string) => void;
  /**
   * A tap that previews instead of opening: the county was too small to have
   * been tapped on purpose. Defaults to `onPreview`; a caller can also bring
   * the card into view, since on a phone it is below the map.
   */
  readonly onTapPreview?: (fips: string) => void;
  readonly onOpen: (fips: string) => void;
}

/** True when the drawn county is too small to have been tapped on purpose. */
export function isTooSmallToTap(element: Element): boolean {
  const { width, height } = element.getBoundingClientRect();
  return Math.min(width, height) < MIN_TAP_TARGET_PX;
}

/**
 * The statewide map (#1476): every county outline the region sync published
 * (#1475), drawn as plain SVG paths.
 *
 * Pointing at a county previews it; clicking or tapping opens it (Q1). A tap
 * on a county too small for a finger previews it instead, and the card's
 * "Open" link confirms, so a tiny county is never opened by a near miss.
 *
 * `aria-hidden`: the county list beside it is the same information as real
 * controls, and the keyboard and screen-reader way in (WCAG 2.1.1).
 */
export function StatewideMap({
  shapes,
  activeFips,
  onPreview,
  onTapPreview = onPreview,
  onOpen,
}: StatewideMapProps) {
  // The last pointer's type, read when the click it produced arrives.
  const pointerType = useRef<string>("mouse");

  if (shapes.viewBox.length !== 4) return null;

  // A fixed order. Moving the hovered county to the end of the drawing, so
  // its outline sat on top, moved the element between press and release,
  // and WebKit dropped the click. The outline is a separate overlay instead.
  const drawn = shapes.shapes.filter(
    (shape): shape is MapShape & { fipsCode: string } =>
      shape.path !== "" && Boolean(shape.fipsCode),
  );
  const active = drawn.find((shape) => shape.fipsCode === activeFips);

  const click = (event: MouseEvent<SVGPathElement>, fips: string) => {
    if (
      pointerType.current === "touch" &&
      isTooSmallToTap(event.currentTarget)
    ) {
      onTapPreview(fips);
      return;
    }
    onOpen(fips);
  };

  return (
    <div>
      <svg
        viewBox={shapes.viewBox.join(" ")}
        aria-hidden="true"
        focusable="false"
        // The fixed box the page held while the outlines loaded (#1111).
        className={`block h-auto ${REGION_MAP_BOX}`}
        data-testid="statewide-map"
        onPointerDown={(event: PointerEvent) => {
          pointerType.current = event.pointerType || "mouse";
        }}
      >
        {drawn.map((shape) => (
          <CountyPath
            key={shape.jurisdictionId}
            shape={shape}
            active={shape.fipsCode === activeFips}
            onEnter={onPreview}
            onClick={click}
          />
        ))}
        {active && (
          // Over its neighbours' shared borders; never a click target, so
          // clicks always land on the county itself.
          <path
            d={active.path}
            data-testid="active-outline"
            style={{
              fill: "none",
              stroke: "var(--color-content)",
              strokeWidth: 2,
              pointerEvents: "none",
            }}
            vectorEffect="non-scaling-stroke"
            strokeLinejoin="round"
          />
        )}
      </svg>
      <div className="mt-2 text-xs text-content-dim">
        <ShapeSources sources={distinctSources(shapes.shapes)} />
      </div>
    </div>
  );
}

function CountyPath({
  shape,
  active,
  onEnter,
  onClick,
}: Readonly<{
  shape: MapShape & { fipsCode: string };
  active: boolean;
  onEnter: (fips: string) => void;
  onClick: (event: MouseEvent<SVGPathElement>, fips: string) => void;
}>) {
  const fips = shape.fipsCode;
  return (
    <path
      d={shape.path}
      data-fips={fips}
      data-active={active || undefined}
      // Hairlines in the page colour separate counties without a border
      // around the state; the active county is filled, and outlined by the
      // overlay above.
      style={{
        fill: active ? "var(--color-accent)" : "var(--map-ramp-low)",
        stroke: "var(--color-surface)",
        strokeWidth: 0.75,
      }}
      vectorEffect="non-scaling-stroke"
      strokeLinejoin="round"
      className="cursor-pointer hover:brightness-95"
      onPointerEnter={(event) => {
        // A touch "enter" is the start of a tap, not a hover.
        if (event.pointerType !== "touch") onEnter(fips);
      }}
      onClick={(event) => onClick(event, fips)}
    />
  );
}
