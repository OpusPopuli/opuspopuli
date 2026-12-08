"use client";

import { useTranslation } from "react-i18next";

/**
 * Said beside figures the device saved earlier, shown because checking for
 * the current ones failed (#1551): they may be out of date.
 */
export function SavedCopyNote({ className }: Readonly<{ className?: string }>) {
  const { t } = useTranslation("map");
  return (
    <p className={`text-xs text-content-dim ${className ?? ""}`.trim()}>
      {t("savedCopy")}
    </p>
  );
}
