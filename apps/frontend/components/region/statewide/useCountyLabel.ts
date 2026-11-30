"use client";

import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { countyLabel } from "@/lib/region/counties";

/** `countyLabel` in the reader's language: "Alpine County", "Condado de Alpine". */
export function useCountyLabel(): (name: string) => string {
  const { t } = useTranslation("map");
  return useCallback(
    (name: string) =>
      countyLabel(name, (base) => t("county.label", { name: base })),
    [t],
  );
}
