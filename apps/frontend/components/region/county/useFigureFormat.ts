"use client";

import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { FigureFormat } from "@/lib/region/county-figures";
import { localeOf } from "@/lib/format";

/**
 * A figure's value as a reader reads it. The figures are American, so
 * money and grouping follow US conventions in either language ($104,674,
 * not 104.674 US$), with the reader's language for the words.
 */
export function useFigureFormat(): (
  value: number,
  format: FigureFormat,
) => string {
  const { i18n } = useTranslation("map");
  return useMemo(() => {
    const locale = localeOf(i18n.language);
    const formats: Record<FigureFormat, Intl.NumberFormat> = {
      percent: new Intl.NumberFormat(locale, {
        style: "percent",
        maximumFractionDigits: 1,
      }),
      usd: new Intl.NumberFormat(locale, {
        style: "currency",
        currency: "USD",
        maximumFractionDigits: 0,
      }),
      usdCompact: new Intl.NumberFormat(locale, {
        style: "currency",
        currency: "USD",
        notation: "compact",
        maximumFractionDigits: 2,
      }),
      number: new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }),
      years: new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }),
    };
    return (value, format) =>
      formats[format].format(format === "percent" ? value / 100 : value);
  }, [i18n.language]);
}
