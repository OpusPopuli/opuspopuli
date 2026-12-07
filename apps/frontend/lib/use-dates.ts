"use client";

import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { formatDate, retrievedOn } from "@/lib/format";

/**
 * `formatDate` and `retrievedOn` in the reader's language (#1541), so a
 * Spanish page says "21 de febrero de 2028" rather than "Feb 21, 2028".
 */
export function useDates(): {
  formatDate: (dateStr: string) => string;
  retrievedOn: (retrievedAt: string) => string;
} {
  const { i18n } = useTranslation();
  const language = i18n.language;
  return useMemo(
    () => ({
      formatDate: (dateStr: string) => formatDate(dateStr, language),
      retrievedOn: (retrievedAt: string) => retrievedOn(retrievedAt, language),
    }),
    [language],
  );
}
