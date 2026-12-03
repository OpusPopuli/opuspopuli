import { cn } from "@/lib/ui/cn";

/**
 * Draws ready-made SVG path data (#1498). No map library, no projection and
 * no geometry in the bundle: the region sync built the paths in the frame's
 * viewBox units (#1475), and this lays them out.
 *
 * A plain component with no hooks, so it renders the same on the server and
 * in the browser. It is always `aria-hidden`: a map is a picture of
 * information the page also gives as text (decision 5 in
 * docs/plans/county-map-first.md), never the only way to it.
 */

export type ShapeTone = "land" | "district" | "highlight";

export interface ShapeItem {
  readonly id: string;
  readonly d: string;
  readonly tone: ShapeTone;
}

/**
 * The box a region-wide map is drawn in (#1111). Fixed rather than the
 * region's own proportions, which aren't known until the outlines arrive:
 * a page holds the same box while they load, so nothing below it moves when
 * they do. The drawing fits inside, centred (SVG's default `meet`), for a
 * region of any shape.
 */
export const REGION_MAP_BOX = "aspect-[10/11] w-full";

/**
 * Holds a region-wide map's place while its outlines load: the box and the
 * one-line source caption under it (`text-xs`, one line, `mt-2`).
 */
export function RegionMapPlaceholder({
  className,
}: Readonly<{ className?: string }>) {
  return (
    <div aria-hidden="true" className={className} data-testid="map-placeholder">
      <div className={REGION_MAP_BOX} />
      <div className="mt-2 h-4" />
    </div>
  );
}

export interface ShapesProps {
  /** [minX, minY, width, height]. */
  readonly viewBox: readonly number[];
  /** Drawn in order, so later items sit on top. Empty paths are skipped. */
  readonly items: readonly ShapeItem[];
  readonly className?: string;
  /**
   * Fill the parent's box (`REGION_MAP_BOX`) instead of sizing to the
   * drawing's own proportions.
   */
  readonly fill?: boolean;
}

const TONE: Record<ShapeTone, string> = {
  land: "fill-surface-sunk stroke-content-dim",
  district: "fill-transparent stroke-content-dim",
  highlight: "fill-accent stroke-content",
};

export function Shapes({ viewBox, items, className, fill }: ShapesProps) {
  if (viewBox.length !== 4) return null;
  const [, , width, height] = viewBox;
  return (
    <svg
      viewBox={viewBox.join(" ")}
      aria-hidden="true"
      focusable="false"
      // The frame's own ratio, so the box never letterboxes or crops,
      // unless the caller holds a fixed box for it.
      style={fill ? undefined : { aspectRatio: `${width} / ${height}` }}
      className={cn(
        fill ? "block h-full w-full" : "block h-auto w-full",
        className,
      )}
      data-testid="shapes"
    >
      {items
        .filter((item) => item.d !== "")
        .map((item) => (
          <path
            key={`${item.tone}:${item.id}`}
            d={item.d}
            className={TONE[item.tone]}
            strokeWidth={1}
            strokeLinejoin="round"
            // A hairline at any size: the viewBox scales, the stroke doesn't.
            vectorEffect="non-scaling-stroke"
            data-tone={item.tone}
          />
        ))}
    </svg>
  );
}
