"use client";

import { useTranslation } from "react-i18next";
import type { CountyShapes, MapShape } from "@/lib/graphql/shapes";
import { ShapeSources, SourceLink, distinctSources } from "./ShapeSources";
import { Shapes, type ShapeItem } from "./Shapes";

export interface CountyShapeProps {
  readonly shapes: CountyShapes;
  /** The reader's own district, filled. Only ever their home county's. */
  readonly highlightId?: string;
}

/**
 * One county drawn from its stored shapes (#1498): the outline, its
 * districts, the parts far offshore in an inset, and where the lines come
 * from. When the districts don't fit the outline within tolerance, a
 * one-line note says the map is a best effort (R5) and links its source.
 */
export function CountyShape({ shapes, highlightId }: CountyShapeProps) {
  const { t } = useTranslation("region");
  const district = shapes.districts[0];
  const bestEffort = shapes.fit?.bestEffort === true;

  return (
    <figure className="mx-auto w-full max-w-[420px]">
      <div className="flex items-end gap-3" aria-hidden="true">
        <Shapes
          viewBox={shapes.viewBox}
          items={itemsFor(shapes, "path", highlightId)}
          className="min-w-0 flex-1"
        />
        {shapes.inset && (
          <div className="w-1/4 shrink-0 border border-line p-1">
            <Shapes
              viewBox={shapes.inset.viewBox}
              items={itemsFor(shapes, "insetPath", highlightId)}
            />
            <p className="mt-1 text-center text-[11px] leading-tight text-content-dim">
              {t("shapes.inset")}
            </p>
          </div>
        )}
      </div>
      <figcaption className="mt-3 space-y-1 text-xs text-content-dim">
        {bestEffort && district && (
          <p data-testid="shapes-best-effort">
            {t("shapes.bestEffort")}{" "}
            <SourceLink source={district.source}>
              {t("shapes.bestEffortSource")}
            </SourceLink>
          </p>
        )}
        <ShapeSources
          sources={distinctSources([shapes.outline, ...shapes.districts])}
        />
      </figcaption>
    </figure>
  );
}

function itemsFor(
  shapes: CountyShapes,
  key: "path" | "insetPath",
  highlightId: string | undefined,
): ShapeItem[] {
  const d = (shape: MapShape) => shape[key] ?? "";
  return [
    { id: shapes.outline.jurisdictionId, d: d(shapes.outline), tone: "land" },
    ...shapes.districts.map(
      (shape): ShapeItem => ({
        id: shape.jurisdictionId,
        d: d(shape),
        tone: shape.jurisdictionId === highlightId ? "highlight" : "district",
      }),
    ),
  ];
}
