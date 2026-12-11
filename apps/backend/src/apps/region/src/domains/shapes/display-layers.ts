import type {
  BoundarySourcesConfig,
  GeoportalLayerConfig,
  TigerLayerConfig,
} from '@opuspopuli/region-provider';

/** A layer the maps are drawn from: a TIGER display source, or a geoportal
 * layer drawn from itself (#1494). */
export type DisplayLayer = TigerLayerConfig | GeoportalLayerConfig;

/** How a display layer is named in a log line. */
export function displayLayerLabel(layer: DisplayLayer): string {
  if ('display' in layer && layer.display) return layer.display.layerName;
  if ('sourceName' in layer && layer.sourceName) return layer.sourceName;
  return 'url' in layer ? layer.url : '';
}

/** Every layer the maps are drawn from, in config order. */
export function displayLayersOf(
  groups: BoundarySourcesConfig[],
): DisplayLayer[] {
  return groups.flatMap((g) => [
    ...(g.tigerLayers ?? []).filter((l) => l.display),
    ...(g.geoportalLayers ?? []).filter((l) => l.drawn),
  ]);
}

/**
 * Display layers whose rows can't be told apart (#1475).
 *
 * Each display layer owns the rows of its jurisdiction type whose code
 * starts with its `fipsPrefix`. Two layers of one type whose prefixes
 * overlap — equal, or one a prefix of the other ('' overlaps everything) —
 * would both claim the same rows: each fetch would mark the other's rows
 * "not covered", and both would look stale forever. Such layers are
 * ambiguous config, not something to guess at: they're left out, loudly.
 *
 * Returns the ambiguous layers (by identity) and one message per clash.
 *
 * The same rule rejects such configs in opuspopuli-regions
 * (`src/cli/lib/display-layers.ts`). Change both together.
 */
export function ambiguousDisplayLayers(groups: BoundarySourcesConfig[]): {
  layers: Set<DisplayLayer>;
  clashes: string[];
} {
  const withDisplay = displayLayersOf(groups);
  const layers = new Set<DisplayLayer>();
  const clashes: string[] = [];
  withDisplay.forEach((a, i) => {
    for (const b of withDisplay.slice(i + 1)) {
      if (a.jurisdictionType !== b.jurisdictionType) continue;
      const pa = a.fipsPrefix ?? '';
      const pb = b.fipsPrefix ?? '';
      if (pa.startsWith(pb) || pb.startsWith(pa)) {
        layers.add(a);
        layers.add(b);
        clashes.push(
          `${a.jurisdictionType} display layers '${displayLayerLabel(a)}' (prefix '${pa}') ` +
            `and '${displayLayerLabel(b)}' (prefix '${pb}') claim the same rows`,
        );
      }
    }
  });
  return { layers, clashes };
}
