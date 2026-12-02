"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/ui/cn";
import { countyHref } from "@/lib/region/counties";
import { findByType } from "@/lib/region-stack";
import { useJurisdictions } from "@/components/region/JurisdictionsContext";
import { useCountyLabel } from "@/components/region/statewide/useCountyLabel";

export type Level = "STATE" | "COUNTY" | "CITY";

interface LevelNavProps {
  /** The view the reader is on. */
  readonly current: Level;
  /**
   * The county the strip's centre names and links to: the county being
   * viewed, on a county's page. Elsewhere it's the reader's own county, or
   * every county when that isn't known. So after browsing another county,
   * "up a level" and back returns to your own: the strip is about where you
   * live, and "All counties" is the way back to the rest.
   */
  readonly county?: { readonly fips: string; readonly name: string };
}

/**
 * The level strip, State ‹ County › City & town (#1478, plan decision 1).
 * The county is the premise, so it's always in the centre: left goes up a
 * level, right goes down. Federal isn't here (decision 2).
 *
 * Plain links in a list, so it's a keyboard path like any other; the view
 * the reader is on is marked `aria-current="page"` and isn't a link.
 */
export function LevelNav({ current, county }: LevelNavProps) {
  const { t } = useTranslation("map");
  const label = useCountyLabel();
  const { jurisdictions } = useJurisdictions();
  const home = findByType(jurisdictions, "COUNTY")?.jurisdiction;

  const focus =
    county ??
    (home?.fipsCode ? { fips: home.fipsCode, name: home.name } : undefined);

  const levels: {
    level: Level;
    name: string;
    sublabel: string;
    href: string;
  }[] = [
    {
      level: "STATE",
      name: t("levelNav.state"),
      sublabel: t("levelNav.up"),
      href: "/region/state",
    },
    {
      level: "COUNTY",
      name: focus ? label(focus.name) : t("levelNav.county"),
      sublabel: t("levelNav.focus"),
      href: focus ? countyHref(focus.fips) : "/region/counties",
    },
    {
      level: "CITY",
      name: t("levelNav.city"),
      sublabel: t("levelNav.down"),
      href: "/region/city",
    },
  ];

  return (
    <nav aria-label={t("levelNav.label")} className="mb-8">
      <ol className="grid grid-cols-3 gap-2 border-b border-line pb-3 text-center">
        {levels.map(({ level, name, sublabel, href }, index) => {
          const here = level === current;
          const arrow = index === 0 ? "‹ " : "";
          const after = index === 2 ? " ›" : "";
          const body = (
            <>
              <span
                className={cn(
                  "block font-semibold",
                  here ? "text-content" : "text-content-dim",
                )}
              >
                <span aria-hidden="true">{arrow}</span>
                {name}
                <span aria-hidden="true">{after}</span>
              </span>
              <span className="block text-xs text-content-dim">{sublabel}</span>
            </>
          );
          return (
            <li key={level}>
              {here ? (
                <span
                  aria-current="page"
                  // Ink, not gold: the marker that says "you are here" must
                  // reach 3:1 against the page (WCAG 1.4.11).
                  className="block border-b-[3px] border-content px-2 py-1"
                >
                  {body}
                </span>
              ) : (
                <Link
                  href={href}
                  prefetch={false}
                  className="block rounded px-2 py-1 hover:bg-surface-sunk focus-visible:outline-2 focus-visible:outline-offset-2"
                >
                  {body}
                </Link>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
