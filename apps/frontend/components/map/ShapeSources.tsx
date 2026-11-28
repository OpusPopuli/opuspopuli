"use client";

import { useTranslation } from "react-i18next";
import type { ShapeSource } from "@/lib/graphql/shapes";
import { formatDate } from "@/lib/format";

/** Each distinct source once, in the order given. */
export function distinctSources(
  shapes: readonly { readonly source: ShapeSource }[],
): ShapeSource[] {
  const seen = new Map<string, ShapeSource>();
  for (const shape of shapes) {
    if (!seen.has(shape.source.url)) seen.set(shape.source.url, shape.source);
  }
  return Array.from(seen.values());
}

/**
 * The retrieval day in UTC. These lines are drawn on the server and again in
 * the browser; a timestamp formatted in each one's own zone can land on
 * different days and make React discard the server's drawing.
 */
export function retrievedOn(retrievedAt: string): string {
  const when = new Date(retrievedAt);
  return Number.isNaN(when.getTime())
    ? retrievedAt
    : formatDate(when.toISOString().slice(0, 10));
}

/** "Lines: <source>, <date>", one per source a map's lines come from. */
export function ShapeSources({
  sources,
}: {
  readonly sources: readonly ShapeSource[];
}) {
  const { t } = useTranslation("region");
  return (
    <>
      {sources.map((source) => (
        <p key={source.url} data-testid="shape-source">
          {t("shapes.source")}{" "}
          <SourceLink source={source}>{source.name}</SourceLink>
          {", "}
          {retrievedOn(source.retrievedAt)}
        </p>
      ))}
    </>
  );
}

/**
 * The gateway only stores HTTPS sources; anything else is shown as text
 * rather than trusted as a link.
 */
export function SourceLink({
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
