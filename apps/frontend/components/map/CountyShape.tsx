"use client";

import { useTranslation } from "react-i18next";
import type { CountyShapes, MapShape, ShapeSource } from "@/lib/graphql/shapes";
import { formatDate } from "@/lib/format";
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
        {sourcesOf(shapes).map((source) => (
          <p key={source.url}>
            {t("shapes.source")}{" "}
            <SourceLink source={source}>{source.name}</SourceLink>
            {", "}
            {formatDate(source.retrievedAt)}
          </p>
        ))}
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

/** Each distinct source once: the outline's, then the districts'. */
function sourcesOf(shapes: CountyShapes): ShapeSource[] {
  const seen = new Map<string, ShapeSource>();
  for (const shape of [shapes.outline, ...shapes.districts]) {
    if (!seen.has(shape.source.url)) seen.set(shape.source.url, shape.source);
  }
  return Array.from(seen.values());
}

/**
 * The gateway only stores HTTPS sources; anything else is shown as text
 * rather than trusted as a link.
 */
function SourceLink({
  source,
  children,
}: {
  readonly source: ShapeSource;
  readonly children: React.ReactNode;
}) {
  if (!source.url.startsWith("https://")) return <>{children}</>;
  return (
    <a
      href={source.url}
      target="_blank"
      rel="noopener noreferrer"
      className="underline underline-offset-2"
    >
      {children}
    </a>
  );
}
