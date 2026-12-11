"use client";

import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  GET_COUNTY_STATISTIC_LAYER,
  type CountyStatisticLayer,
  type CountyStatisticLayerData,
  type CountyThreshold,
} from "@/lib/graphql/counties";
import {
  STATISTIC_MODES,
  isStatisticMode,
  type MapMode,
} from "@/lib/region/map-layers";
import { useFreshQuery } from "@/lib/use-fresh-query";
import { useFigureFormat } from "@/components/region/county/useFigureFormat";
import type { MapLayer } from "./CountyMap";

export interface MapLayerState {
  readonly layer: MapLayer;
  /** The county figure being shown, with its vintage and source; null for the signature modes. */
  readonly statistic: CountyStatisticLayer | null;
  /** A county's value of that figure, written as a reader reads it; null without one. */
  readonly figureOf: (fips: string) => string | null;
  readonly loading: boolean;
  readonly failed: boolean;
}

const NO_VALUES: ReadonlyMap<string, number> = new Map();

/**
 * What the map shades by in a mode (#1576). The signature modes come from
 * the thresholds already on the page; a county figure is read when its mode
 * is first chosen, and not before.
 */
export function useMapLayer(
  mode: MapMode,
  counties: readonly CountyThreshold[],
): MapLayerState {
  const { t, i18n } = useTranslation("landing");
  const format = useFigureFormat();
  const spec = isStatisticMode(mode) ? STATISTIC_MODES[mode] : null;

  const { data, loading, error } = useFreshQuery<CountyStatisticLayerData>(
    GET_COUNTY_STATISTIC_LAYER,
    { variables: { metric: spec?.metric ?? "" }, skip: spec === null },
  );
  // Only the figure asked for: while another is read, the last one's data
  // must not stand under this one's name.
  const answer = data?.countyStatisticLayer ?? null;
  const statistic = spec && answer?.metric === spec.metric ? answer : null;

  const nf = useMemo(
    () => new Intl.NumberFormat(i18n.language),
    [i18n.language],
  );
  const pf = useMemo(
    () =>
      new Intl.NumberFormat(i18n.language, {
        style: "percent",
        maximumFractionDigits: 2,
      }),
    [i18n.language],
  );

  const layer = useMemo((): MapLayer => {
    if (spec) {
      const values: ReadonlyMap<string, number> = statistic
        ? new Map(statistic.counties.map((c) => [c.fips, c.value]))
        : NO_VALUES;
      const label = t(`counties.layers.${mode}`);
      return {
        values,
        scale: spec.scale,
        describe: (county) => {
          const value = values.get(county.fips);
          return value === undefined ? [] : [format(value, spec.format), label];
        },
      };
    }
    // The signature modes: what a county measure needs, by share or count.
    const values = new Map(
      counties.flatMap((c): [string, number][] => {
        const value =
          mode === "share" ? c.shareOfRegistered : c.signaturesRequired;
        // `== null`: a cached or partial row may lack the field entirely.
        return value == null ? [] : [[c.fips, value]];
      }),
    );
    return {
      values,
      scale: mode === "people" ? "log" : "linear",
      describe: (county) => [
        `${nf.format(county.signaturesRequired)} ${t("counties.rail.signaturesRequired").toLowerCase()}`,
        ...(county.shareOfRegistered === null
          ? []
          : [
              `${pf.format(county.shareOfRegistered)} ${t("counties.rail.shareOfRegistered").toLowerCase()}`,
            ]),
      ],
    };
  }, [spec, statistic, mode, counties, t, format, nf, pf]);

  // Left to the compiler to memoise: it follows `layer`, which is.
  const figureOf = (fips: string): string | null => {
    const value = spec ? layer.values.get(fips) : undefined;
    return spec && value !== undefined ? format(value, spec.format) : null;
  };

  return {
    layer,
    statistic,
    figureOf,
    loading: spec !== null && loading,
    failed: spec !== null && error !== undefined && statistic === null,
  };
}
