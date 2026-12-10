"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import { useQuery } from "@apollo/client/react";
import {
  GET_REGION_INFO,
  type CivicsBlock,
  type CivicsGlossaryEntry,
  type CivicsMeasureType,
  type GovernmentNames,
} from "@/lib/graphql/region";

interface RegionInfoData {
  regionInfo: {
    name?: string;
    civics?: CivicsBlock;
    government?: GovernmentNames | null;
  };
}

interface CivicsContextValue {
  civics: CivicsBlock | null;
  /**
   * The active region's name, as its config gives it (#1499): what copy says
   * in place of a state's name. Null until it loads, or without one.
   */
  regionName: string | null;
  /** What the region calls its government, as its config says (#1557). */
  government: GovernmentNames | null;
  /** Slug → GlossaryEntry lookup map. O(1) per tooltip lookup. */
  glossaryMap: Map<string, CivicsGlossaryEntry>;
  /** Term (lowercase) → GlossaryEntry lookup map. */
  glossaryByTerm: Map<string, CivicsGlossaryEntry>;
  /** Measure type code (e.g. "AB") → MeasureType. For CivicTerm on externalIds. */
  measureTypeByCode: Map<string, CivicsMeasureType>;
  loading: boolean;
}

const CivicsContext = createContext<CivicsContextValue>({
  civics: null,
  regionName: null,
  government: null,
  glossaryMap: new Map(),
  glossaryByTerm: new Map(),
  measureTypeByCode: new Map(),
  loading: false,
});

export function CivicsProvider({ children }: { children: ReactNode }) {
  const { data, loading } = useQuery<RegionInfoData>(GET_REGION_INFO);
  const civics = data?.regionInfo?.civics ?? null;
  const regionName = data?.regionInfo?.name ?? null;
  const government = data?.regionInfo?.government ?? null;

  const glossaryMap = useMemo(() => {
    const map = new Map<string, CivicsGlossaryEntry>();
    if (civics) for (const entry of civics.glossary) map.set(entry.slug, entry);
    return map;
  }, [civics]);

  const glossaryByTerm = useMemo(() => {
    const map = new Map<string, CivicsGlossaryEntry>();
    if (civics)
      for (const entry of civics.glossary)
        map.set(entry.term.toLowerCase(), entry);
    return map;
  }, [civics]);

  const measureTypeByCode = useMemo(() => {
    const map = new Map<string, CivicsMeasureType>();
    if (civics) for (const mt of civics.measureTypes) map.set(mt.code, mt);
    return map;
  }, [civics]);

  const value = useMemo(
    () => ({
      civics,
      regionName,
      government,
      glossaryMap,
      glossaryByTerm,
      measureTypeByCode,
      loading,
    }),
    [
      civics,
      regionName,
      government,
      glossaryMap,
      glossaryByTerm,
      measureTypeByCode,
      loading,
    ],
  );

  return (
    <CivicsContext.Provider value={value}>{children}</CivicsContext.Provider>
  );
}

export function useCivics() {
  return useContext(CivicsContext);
}
