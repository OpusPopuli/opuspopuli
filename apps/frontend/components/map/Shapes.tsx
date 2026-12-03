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

export interface ShapesProps {
  /** [minX, minY, width, height]. */
  readonly viewBox: readonly number[];
  /** Drawn in order, so later items sit on top. Empty paths are skipped. */
  readonly items: readonly ShapeItem[];
  readonly className?: string;
}

const TONE: Record<ShapeTone, string> = {
  land: "fill-surface-sunk stroke-content-dim",
  district: "fill-transparent stroke-content-dim",
  highlight: "fill-accent stroke-content",
};

export function Shapes({ viewBox, items, className }: ShapesProps) {
  if (viewBox.length !== 4) return null;
  const [, , width, height] = viewBox;
  return (
    <svg
      viewBox={viewBox.join(" ")}
      aria-hidden="true"
      focusable="false"
      // The frame's own ratio, so the box never letterboxes or crops.
      style={{ aspectRatio: `${width} / ${height}` }}
      className={cn("block h-auto w-full", className)}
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
