"use client";

import Link from "next/link";
import { useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CountyThreshold } from "@/lib/graphql/counties";
import { byName, countyHref, filterByName } from "@/lib/region/counties";
import { useCountyLabel } from "./useCountyLabel";

const ITEM =
  "inline-block py-1 text-left text-content underline-offset-2 hover:underline";

/**
 * Every county as a link, with a search (#1476). This is the map's
 * equivalent for the keyboard and for screen readers (WCAG 2.1.1): nothing
 * the map does is out of reach from here.
 *
 * The count of matches is announced politely as the reader types, so a
 * screen-reader user knows the list changed without leaving the field.
 */
export function CountyDirectory({
  counties,
  onPreview,
  onChoose,
}: Readonly<{
  counties: readonly CountyThreshold[];
  /** Show a county in the card as the reader moves through the list. */
  onPreview?: (fips: string) => void;
  /**
   * Choose a county rather than open it: "Where do you live?" (#1479).
   * Each county is then a button, since it changes something rather than
   * going somewhere.
   */
  onChoose?: (fips: string) => void;
}>) {
  const { t, i18n } = useTranslation("map");
  const label = useCountyLabel();
  const [query, setQuery] = useState("");
  const searchId = useId();

  // Searched and sorted by the name the reader sees, in their language.
  const labelled = useMemo(
    () =>
      byName(
        counties.map((county) => ({ county, name: label(county.name) })),
        i18n.language,
      ),
    [counties, label, i18n.language],
  );
  const matches = useMemo(
    () => filterByName(labelled, query),
    [labelled, query],
  );

  return (
    <section aria-labelledby={`${searchId}-heading`}>
      <h2 id={`${searchId}-heading`} className="sr-only">
        {t("directory.heading")}
      </h2>
      <label
        htmlFor={searchId}
        className="block text-sm font-semibold text-content"
      >
        {t("directory.search")}
      </label>
      <input
        id={searchId}
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        autoComplete="off"
        className="mt-1 w-full rounded border border-line bg-surface px-3 py-2 text-content"
      />
      <p
        role="status"
        aria-live="polite"
        className="mt-2 text-sm text-content-dim"
        data-testid="county-count"
      >
        {matches.length === 0
          ? t("directory.none", { query: query.trim() })
          : t("directory.count", { count: matches.length })}
      </p>
      {matches.length > 0 && (
        <ul className="mt-2 gap-x-6 sm:columns-2" data-testid="county-list">
          {matches.map(({ county, name }) => (
            <li key={county.fips} className="break-inside-avoid">
              {onChoose ? (
                <button
                  type="button"
                  className={ITEM}
                  onClick={() => onChoose(county.fips)}
                >
                  {name}
                </button>
              ) : (
                <Link
                  href={countyHref(county.fips)}
                  // A list of every county: one prefetch each would be
                  // dozens of Worker requests per scroll (#1174).
                  prefetch={false}
                  className={ITEM}
                  onFocus={() => onPreview?.(county.fips)}
                  onMouseEnter={() => onPreview?.(county.fips)}
                >
                  {name}
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
