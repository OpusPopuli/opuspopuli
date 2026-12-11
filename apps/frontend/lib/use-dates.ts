"use client";

import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  formatDate,
  formatDateTime,
  relativeTime,
  retrievedOn,
} from "@/lib/format";

/**
 * `formatDate`, `retrievedOn`, `formatDateTime` and `relativeTime` in the
 * reader's language (#1541, #1547), so a Spanish page says "21 de febrero de
 * 2028" rather than "Feb 21, 2028".
 */
export function useDates(): {
  formatDate: (dateStr: string) => string;
  retrievedOn: (retrievedAt: string) => string;
  formatDateTime: (dateStr: string) => string;
  relativeTime: (date: string | Date) => string;
} {
  const { i18n } = useTranslation();
  const language = i18n.language;
  return useMemo(
    () => ({
      formatDate: (dateStr: string) => formatDate(dateStr, language),
      retrievedOn: (retrievedAt: string) => retrievedOn(retrievedAt, language),
      formatDateTime: (dateStr: string) => formatDateTime(dateStr, language),
      relativeTime: (date: string | Date) => relativeTime(date, language),
    }),
    [language],
  );
}
