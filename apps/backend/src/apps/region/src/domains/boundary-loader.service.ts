import { Injectable, Logger } from '@nestjs/common';
import { DbService } from '@opuspopuli/relationaldb-provider';
import {
  PluginRegistryService,
  type BoundarySourcesConfig,
  type GeoportalLayerConfig,
  type TigerLayerConfig,
} from '@opuspopuli/region-provider';
import {
  TigerFetcher,
  displaySourceKey,
  type DisplayRow,
} from './boundary-fetchers/tiger.fetcher';
import {
  ambiguousDisplayLayers,
  type DisplayLayer,
} from './shapes/display-layers';
import {
  ShapesBuilderService,
  type ShapesBuildResult,
} from './shapes/shapes-builder.service';
import {
  type ShapesPublishResult,
  ShapesPublisherService,
} from './shapes/shapes-publisher.service';
import { GeoportalFetcher } from './boundary-fetchers/geoportal.fetcher';
import type {
  BoundaryRow,
  RegionContext,
} from './boundary-fetchers/arcgis.utils';

// Re-export so existing imports of `BoundaryRow` from this module stay
// valid. The type now lives in arcgis.utils.ts so the shared builder helper
// can construct it without a circular dependency.
export type { BoundaryRow };

/**
 * Number of upsert operations issued in parallel during loadAll(). Each
 * row hits the DB twice (Prisma upsert + $executeRaw for geometry), so
 * 50 in flight means ~100 concurrent connections-worth of work at peak.
 * That sits well below the Prisma client's default pool limit (24 × 1.5x
 * burst) but materially reduces wall-clock load time vs sequential.
 *
 * Bump cautiously — too high and the boot-time load starves other queries
 * (jurisdiction-resolution, region sync) hitting the same pool.
 */
const UPSERT_CONCURRENCY = 50;

// BoundaryRow + the type itself moved to ./boundary-fetchers/arcgis.utils.ts
// so the shared row-builder helper (used by both fetchers) can construct
// it without circular module dependencies. Re-exported above so callers
// importing from this module are unaffected.

export type BoundarySkipReason =
  | 'no-active-plugin'
  | 'no-boundary-sources'
  | 'already-populated';

/** Outcome of the display-geometry step (#1475). */
export interface DisplayLoadResult {
  skipped?: BoundarySkipReason;
  /** Jurisdictions whose display geometry was written. */
  updated: number;
  /** Display features whose key matched no jurisdiction. */
  unmatched: number;
  /** Rows the display source doesn't cover (e.g. a water-only district),
   * recorded as checked so they aren't re-fetched or awaited forever. */
  uncovered: number;
  /** Layers already current, so not fetched. */
  current: number;
  /** Layers whose fetch or write threw; the rest still ran. */
  failedLayers: number;
  /** Layers left out because another display layer of their type claims
   * the same rows (overlapping fipsPrefix). A config error. */
  ambiguousLayers: number;
}

type SourceGroup = { sources: BoundarySourcesConfig; ctx: RegionContext };

/** The active region's sources, resolved once per load. */
type RegionGroups =
  | { skip: BoundarySkipReason }
  | { region: SourceGroup; counties: SourceGroup[] };

/** Outcome of a single loadAll() call. Surfaces enough detail for an
 * operator to tell loaded-vs-skipped, partial-vs-clean, at a glance. */
export interface BoundaryLoadResult {
  /** True when the load ran (or successfully skipped). False only on hard
   * errors the catch couldn't surface — currently nothing maps here. */
  ok: boolean;
  /** Reason loadAll() short-circuited without fetching. Absent on a real
   * run. */
  skipped?: BoundarySkipReason;
  /** The display-geometry step, which runs after the boundary step whether
   * or not that one skipped (#1475). */
  display?: DisplayLoadResult;
  /** The map-shapes step, last; rebuilt when either step above changed
   * anything, or when no shapes exist yet (#1475). */
  shapes?: ShapesBuildResult;
  /** Publishing the shapes to public storage for the map (#1498). */
  publish?: ShapesPublishResult;
  counts: {
    /** Rows already in jurisdictions before this run. */
    existing: number;
    /** Rows successfully inserted or updated this run. */
    upserted: number;
    /** Rows that errored (per-row try/catch). */
    failed: number;
    /** Rows the fetchers returned without a fipsCode AND without an ocdId
     * — can't be upserted because there's no idempotency key. */
    missingKey: number;
  };
}

/**
 * Loads civic-boundary geometries (counties, cities, state legislative
 * districts, school districts, special districts) into the `jurisdictions`
 * table from the active region plugin's `boundarySources` config.
 *
 * Design (opuspopuli#804, paired with opuspopuli-regions#51):
 *  - Idempotent: skip-when-populated unless `force: true` is passed (via
 *    the admin refreshBoundaries mutation). The boot-time run lives in
 *    BoundaryBootService, in the region service only (#1475), and can be
 *    disabled with `FORCE_RELOAD_BOUNDARIES=skip-boot` — useful for tests.
 *  - Non-fatal: per-row errors logged + counted, never thrown. The boot-time
 *    caller treats this as a detached background task.
 *  - Boot-time partial loads are recoverable: if the region service crashes
 *    or shuts down mid-load, the next admin refreshBoundaries({ force:
 *    true }) re-upserts every row idempotently. Skip-when-populated still
 *    kicks in on the next boot, so partial state is sticky until the
 *    operator runs the force refresh.
 *  - Bounded-context-correct: owned by the region service. db-migrate stays
 *    out of jurisdiction-table writes (which would violate bounded contexts
 *    per CLAUDE.md).
 *  - Fetchers are injected (subtask 5) — this service is the orchestrator
 *    + persistence layer only. Pure unit-testable surface.
 */
@Injectable()
export class BoundaryLoaderService {
  private readonly logger = new Logger(BoundaryLoaderService.name);

  constructor(
    private readonly db: DbService,
    private readonly pluginRegistry: PluginRegistryService,
    private readonly tigerFetcher: TigerFetcher,
    private readonly geoportalFetcher: GeoportalFetcher,
    private readonly shapesBuilder: ShapesBuilderService,
    private readonly shapesPublisher: ShapesPublisherService,
  ) {}

  /**
   * Load all boundary geometries for the active region.
   * Caller is responsible for choosing detached-vs-awaited semantics
   * (BoundaryBootService in the region service: detached; admin mutation
   * and the worker's `boundaries` job: awaited).
   */
  async loadAll(opts: { force?: boolean } = {}): Promise<BoundaryLoadResult> {
    const groups = await this.resolveGroups();
    const result = await this.loadBoundaries(opts, groups);
    if ('skip' in groups) return result;

    const display = await this.loadDisplay(groups, opts);
    const changed = result.counts.upserted > 0 || display.updated > 0;
    const shapes = await this.buildShapes(
      groups,
      opts.force === true || changed,
    );
    const publish = await this.publishShapes(shapes);
    return { ...result, display, shapes, ...(publish && { publish }) };
  }

  /** Region sources and enabled counties' sources, or why there are none. */
  private async resolveGroups(): Promise<RegionGroups> {
    const region = this.resolveRegionSources();
    if ('skip' in region) return region;
    return { region, counties: await this.collectCountyBoundarySources() };
  }

  /**
   * Shapes come from the geometry the two steps above wrote. Forced when
   * either changed something; otherwise the builder rebuilds only if its
   * inputs' fingerprint moved. A failure is reported, never thrown, so the
   * boundary and display results above still reach the caller.
   */
  private async buildShapes(
    groups: { region: SourceGroup; counties: SourceGroup[] },
    force: boolean,
  ): Promise<ShapesBuildResult> {
    try {
      return await this.shapesBuilder.build(
        groups.region.sources,
        groups.counties.map((c) => c.sources),
        { force },
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`BoundaryLoader: shapes build failed (${message}).`);
      return { frames: 0, shapes: 0, incompleteTypes: [], error: message };
    }
  }

  /**
   * Publish what the shapes step left in the database, whether it rebuilt or
   * found them current: the first deploy after #1498 has shapes but nothing
   * published. Not after a failed build, nor while another service is mid-
   * replace, which would publish the shapes it is about to overwrite.
   * Reported, never thrown, like the build.
   */
  private async publishShapes(
    built: ShapesBuildResult,
  ): Promise<ShapesPublishResult | undefined> {
    if (built.error || built.skipped === 'busy') return undefined;
    try {
      return await this.shapesPublisher.publish();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`BoundaryLoader: shapes publish failed (${message}).`);
      return { files: 0, bytes: 0, pruned: 0, error: message };
    }
  }

  private async loadBoundaries(
    opts: { force?: boolean },
    groups: RegionGroups,
  ): Promise<BoundaryLoadResult> {
    // Count jurisdictions that actually HAVE a boundary, not jurisdictions
    // that exist (#1107).
    //
    // This gate used to be `jurisdiction.count()`, which conflates "rows
    // exist" with "boundaries are loaded". Region plugin seeding creates
    // jurisdiction identity — name, fips_code, type — without geometry, so on
    // any seeded node the count was non-zero from the first boot and this
    // loader skipped forever. Production ran for months at 231 jurisdictions
    // and 0 boundaries, logging "already loaded" every time.
    //
    // The cost was not cosmetic: jurisdiction-resolution.service.ts runs a
    // PostGIS containment query against this column, so county representatives
    // could never resolve, and the warning it emits ("boundary geometries
    // don't cover this point") described the symptom rather than the cause.
    //
    // Raw SQL because `boundary` is Unsupported() in the Prisma schema — the
    // typed client cannot express a filter on it.
    const withBoundary = await this.db.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count FROM jurisdictions WHERE boundary IS NOT NULL
    `;
    const existing = withBoundary?.[0]?.count ?? 0;
    // A map newly configured beside one already loaded (#1494) is loaded
    // without a forced refresh: a node with boundaries would otherwise skip
    // it until someone remembered to force one.
    const unloaded = await this.unloadedLayers(groups);
    if (unloaded.size > 0) {
      this.logger.log(
        `BoundaryLoader: map(s) ${[...new Set(unloaded.values())].join(', ')} configured but not loaded — loading ${opts.force ? 'all layers' : 'those layers'}.`,
      );
    }
    const precheck = this.checkPreconditions(
      existing,
      { force: opts.force || unloaded.size > 0 },
      groups,
    );
    if ('skip' in precheck) return precheck.skip;
    // Unforced, only the missing maps' layers are fetched: a source that is
    // down costs one layer's fetch a day until it answers, not a full reload.
    const only =
      opts.force || existing === 0
        ? undefined
        : (layer: BoundaryLayer) => unloaded.has(layer);

    const { region, counties } = precheck;

    // Upsert each source-group as soon as it is fetched, instead of
    // accumulating every row and upserting once at the very end (#1122).
    // County-published boundaries (#1136) are fetched last, so a single
    // end-of-run upsert made them the guaranteed casualty of any mid-load
    // interruption (Cloudflare 524, container restart): the state layers
    // persisted, the county rows never reached the DB, and re-running just
    // re-truncated at the same point. Persisting per group means a load cut
    // short still keeps whatever groups already completed.
    let upserted = 0;
    let failed = 0;
    let missingKey = 0;
    // Layer by layer, in config order (#1526): a layer whose rows adopt a
    // new code frees the old one before a later layer writes it. Rows
    // within a layer still go in parallel.
    const applyGroup = async (layers: BoundaryRow[][]): Promise<void> => {
      for (const layerRows of layers) {
        const r = await this.executeUpserts(layerRows);
        upserted += r.upserted;
        failed += r.failed;
        missingKey += r.missingKey;
      }
    };

    // State-level sources first, then each enabled county's own layers.
    // Counties without boundarySources (57 of 58 today) cost one indexed
    // DB read total via collectCountyBoundarySources().
    await applyGroup(await this.fetchAll(region.sources, region.ctx, only));
    for (const county of counties) {
      // Isolate per county: one county's flaky published endpoint must not
      // sink the whole refresh (or the state group already persisted above).
      // Its rows are already committed by the time the next county runs.
      try {
        await applyGroup(await this.fetchAll(county.sources, county.ctx, only));
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.error(
          `BoundaryLoader: a county boundary group failed (${message}) — ` +
            `continuing with the remaining groups.`,
        );
      }
    }

    this.logger.log(
      `BoundaryLoader: ${upserted} upserted, ${failed} failed, ${missingKey} skipped (no key). ` +
        `existing=${existing}, force=${opts.force ?? false}.`,
    );
    return {
      // ok = no per-row upsert errors. When the load succeeds partially
      // (some failed), this flips false so operators can write a single
      // boolean alarm against the result.
      ok: failed === 0,
      counts: { existing, upserted, failed, missingKey },
    };
  }

  /**
   * The configured layers whose map has no boundary loaded yet, each with a
   * label for the log. An unforced load fetches exactly these.
   *
   * - **Region layers** (#1494): only named maps (vintages). The unnamed map
   *   is the one the populated-skip already accounts for.
   * - **County layers** (#1607): every layer, vintage or not, and scoped to
   *   the county. Keyed on type and map alone, Sonoma's loaded supervisorial
   *   districts made every later county's look loaded, and an unnamed county
   *   layer was never considered at all — so a county enabled after the
   *   first load had no districts until someone forced a full refresh.
   */
  private async unloadedLayers(
    groups: RegionGroups,
  ): Promise<Map<BoundaryLayer, string>> {
    if ('skip' in groups) return new Map();
    const out = new Map<BoundaryLayer, string>();
    await this.addUnloadedRegionLayers(groups.region, out);
    for (const county of groups.counties) {
      await this.addUnloadedCountyLayers(county, out);
    }
    return out;
  }

  private async addUnloadedRegionLayers(
    region: SourceGroup,
    out: Map<BoundaryLayer, string>,
  ): Promise<void> {
    const named = layersOf(region.sources).filter(
      (l) => (l.vintage ?? '') !== '',
    );
    if (named.length === 0) return;
    const configured = [...new Set(named.map(mapKeyOf))];
    // By type and map: two types sharing a map name are two maps.
    const loaded = await this.db.$queryRaw<{ key: string }[]>`
      SELECT DISTINCT type::text || ':' || vintage AS key FROM jurisdictions
       WHERE boundary IS NOT NULL
         AND type::text || ':' || vintage = ANY(${configured}::text[])
    `;
    const have = new Set((loaded ?? []).map((r) => r.key));
    for (const layer of named) {
      if (!have.has(mapKeyOf(layer))) out.set(layer, mapKeyOf(layer));
    }
  }

  /**
   * A county layer is loaded when a row of its type and map carries a
   * boundary under the county's own OCD prefix. A county without an
   * `ocdIdPrefix` cannot be told apart from its neighbours, so it is left to
   * a forced refresh, as before.
   */
  private async addUnloadedCountyLayers(
    county: SourceGroup,
    out: Map<BoundaryLayer, string>,
  ): Promise<void> {
    const prefix = county.sources.ocdIdPrefix;
    if (!prefix) return;
    for (const layer of layersOf(county.sources)) {
      const found = await this.db.$queryRaw<{ one: number }[]>`
        SELECT 1 AS one FROM jurisdictions
         WHERE boundary IS NOT NULL
           AND type::text = ${layer.jurisdictionType}
           AND vintage = ${layer.vintage ?? ''}
           AND starts_with(ocd_id, ${`${prefix}/`})
         LIMIT 1
      `;
      if ((found ?? []).length === 0) {
        out.set(layer, `${prefix.split('/').at(-1)} ${mapKeyOf(layer)}`);
      }
    }
  }

  /**
   * Boundary sources declared by ENABLED county plugins (#1136).
   *
   * Reads `region_plugins` rows the same way RegionSyncService enumerates
   * county plugins (parentRegionId set + enabled), but goes straight to the
   * config JSON instead of constructing DeclarativeRegionPlugin — the plugin
   * constructor demands a scraping pipeline, and boundary loading needs
   * nothing but `boundarySources`, `fipsCode` and `stateCode`.
   *
   * Each county carries its own ctx: `${fipsCode}` in a county layer's WHERE
   * or templates must substitute the COUNTY fips (06097), not the state's,
   * and each `boundarySources.ocdIdPrefix` already scopes OCD-IDs per county.
   * A county missing fipsCode/stateCode is skipped loudly — same contract as
   * the state-plugin guard in checkPreconditions.
   */
  private async collectCountyBoundarySources(): Promise<
    Array<{ sources: BoundarySourcesConfig; ctx: RegionContext }>
  > {
    const countyRows = await this.db.regionPlugin.findMany({
      where: { parentRegionId: { not: null }, enabled: true },
      select: { name: true, config: true },
      orderBy: { name: 'asc' },
    });

    const out: Array<{ sources: BoundarySourcesConfig; ctx: RegionContext }> =
      [];
    for (const row of countyRows) {
      const config = row.config as {
        boundarySources?: BoundarySourcesConfig;
        fipsCode?: string;
        stateCode?: string;
      } | null;
      const sources = config?.boundarySources;
      if (!sources) continue;
      if (!config?.fipsCode || !config?.stateCode) {
        this.logger.warn(
          `BoundaryLoader: county plugin ${row.name} declares boundarySources ` +
            `but is missing fipsCode/stateCode — skipping its layers.`,
        );
        continue;
      }
      out.push({
        sources,
        ctx: { fipsCode: config.fipsCode, stateCode: config.stateCode },
      });
    }
    if (out.length > 0) {
      this.logger.log(
        `BoundaryLoader: ${out.length} county plugin(s) contribute boundary sources.`,
      );
    }
    return out;
  }

  /**
   * Run every precondition that can short-circuit the load. Returns either
   * a `{ skip }` wrapper with the early-return result, or a `{ sources, ctx }`
   * proceed payload. Pulling these out of loadAll() keeps each branch's
   * intent obvious and drops loadAll()'s cognitive complexity below the
   * SonarJS 15 gate.
   */
  private checkPreconditions(
    existing: number,
    opts: { force?: boolean },
    groups: RegionGroups,
  ):
    | { skip: BoundaryLoadResult }
    | { region: SourceGroup; counties: SourceGroup[] } {
    const baseCounts = { existing, upserted: 0, failed: 0, missingKey: 0 };
    if ('skip' in groups) {
      return { skip: { ok: true, skipped: groups.skip, counts: baseCounts } };
    }

    if (existing > 0 && !opts.force) {
      this.logger.log(
        `BoundaryLoader: ${existing} jurisdictions already have boundaries — skipping. ` +
          `Run the refreshBoundaries(force: true) admin mutation to re-fetch.`,
      );
      return {
        skip: { ok: true, skipped: 'already-populated', counts: baseCounts },
      };
    }
    return groups;
  }

  /**
   * The active region's boundary sources and substitution context, or why
   * there are none. Shared by the boundary and display steps.
   */
  private resolveRegionSources():
    | { skip: BoundarySkipReason }
    | { sources: BoundarySourcesConfig; ctx: RegionContext } {
    const plugin = this.pluginRegistry.getActive();
    if (!plugin) {
      this.logger.warn(
        'BoundaryLoader: no active region plugin — skipping load.',
      );
      return { skip: 'no-active-plugin' };
    }

    const sources = plugin.getBoundarySources?.();
    if (!sources) {
      this.logger.debug(
        `BoundaryLoader: plugin ${plugin.getName()} has no boundarySources — skipping load.`,
      );
      return { skip: 'no-boundary-sources' };
    }

    // Per-config substitution context. fipsCode + stateCode are sourced
    // from the active plugin's regionInfo; both are required for boundary
    // fetching. Plugins without them shouldn't declare boundarySources in
    // the first place — but if they do, log loudly and bail rather than
    // sending empty substitutions to TIGER (would silently return no rows).
    const info = plugin.getRegionInfo();
    if (!info.fipsCode || !info.stateCode) {
      this.logger.warn(
        `BoundaryLoader: plugin ${info.id} declared boundarySources but is missing ` +
          `fipsCode (${info.fipsCode ?? 'unset'}) or stateCode (${info.stateCode ?? 'unset'}) — skipping load.`,
      );
      return { skip: 'no-boundary-sources' };
    }

    return {
      sources,
      ctx: { fipsCode: info.fipsCode, stateCode: info.stateCode },
    };
  }

  /**
   * Display geometry (#1475): each layer's configured display source — the
   * shoreline-clipped version maps are drawn from — written to
   * `display_boundary` on the rows the boundary step keyed. Never touches
   * `boundary`, which address-to-district resolution reads.
   *
   * Layer by layer: a layer is fetched only when a row of its type lacks
   * display geometry or got it from a different source (or when forced).
   * So a layer that failed last time is retried, a source changed in config
   * is picked up, and a node whose boundaries loaded long ago gets display
   * geometry, all without a full forced reload. One layer failing doesn't
   * stop the others.
   */
  private async loadDisplay(
    groups: { region: SourceGroup; counties: SourceGroup[] },
    opts: { force?: boolean },
  ): Promise<DisplayLoadResult> {
    const result = {
      updated: 0,
      unmatched: 0,
      uncovered: 0,
      current: 0,
      failedLayers: 0,
      ambiguousLayers: 0,
    };
    const ambiguous = ambiguousDisplayLayers([
      groups.region.sources,
      ...groups.counties.map((c) => c.sources),
    ]);
    ambiguous.clashes.forEach((clash) =>
      this.logger.error(
        `BoundaryLoader: ${clash} — both left out; give each a distinct fipsPrefix.`,
      ),
    );
    for (const group of [groups.region, ...groups.counties]) {
      await this.displayGroup(group, ambiguous.layers, opts, result);
    }

    this.logger.log(displaySummary(result));
    return result;
  }

  /** One source group's display layers, TIGER and drawn (#1494). */
  private async displayGroup(
    group: SourceGroup,
    ambiguous: Set<DisplayLayer>,
    opts: { force?: boolean },
    result: DisplayLoadResult,
  ): Promise<void> {
    for (const layer of group.sources.tigerLayers ?? []) {
      if (!layer.display) continue;
      if (ambiguous.has(layer)) result.ambiguousLayers++;
      else await this.tryDisplayLayer(layer, group.ctx, opts, result);
    }
    for (const layer of group.sources.geoportalLayers ?? []) {
      if (!layer.drawn) continue;
      if (ambiguous.has(layer)) result.ambiguousLayers++;
      else result.updated += await this.drawFromBoundary(layer, opts);
    }
  }

  /**
   * A geoportal layer drawn from its own geometry (#1494): its source
   * publishes no separate display version, so its rows' display geometry is
   * their boundary, repaired. Only the layer's rows (its type, map and code
   * prefix), and only where not already drawn from it unless forced.
   */
  private async drawFromBoundary(
    layer: GeoportalLayerConfig,
    opts: { force?: boolean },
  ): Promise<number> {
    const key = `${layer.url}#drawn`;
    const prefix = layer.fipsPrefix ?? '';
    return this.db.$executeRaw`
      UPDATE jurisdictions
         SET display_boundary = ST_Multi(
               ST_CollectionExtract(ST_MakeValid(boundary::geometry), 3)
             )::geography,
             display_source = ${key}
       WHERE type::text = ${layer.jurisdictionType}
         AND vintage = ${layer.vintage ?? ''}
         AND boundary IS NOT NULL
         AND left(coalesce(fips_code, ''), length(${prefix})) = ${prefix}
         AND (${opts.force ?? false} OR display_source IS DISTINCT FROM ${key})
    `;
  }

  /** One layer, its failure counted and logged rather than thrown. */
  private async tryDisplayLayer(
    layer: TigerLayerConfig,
    ctx: RegionContext,
    opts: { force?: boolean },
    result: DisplayLoadResult,
  ): Promise<void> {
    try {
      await this.loadDisplayLayer(layer, ctx, opts, result);
    } catch (err) {
      result.failedLayers++;
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `BoundaryLoader: display layer '${layer.display?.layerName}' failed (${message}) — continuing.`,
      );
    }
  }

  private async loadDisplayLayer(
    layer: TigerLayerConfig,
    ctx: RegionContext,
    opts: { force?: boolean },
    result: DisplayLoadResult,
  ): Promise<void> {
    const display = layer.display;
    if (!display) return;
    const key = displaySourceKey(display);
    if (
      !opts.force &&
      !(await this.displayStale(
        layer.jurisdictionType,
        layer.fipsPrefix ?? '',
        key,
      ))
    ) {
      result.current++;
      return;
    }
    const fetched = await this.tigerFetcher.fetchDisplay(layer, ctx);
    if (!fetched?.rows.length) return;
    const written = await this.writeDisplay(
      fetched.rows,
      layer.jurisdictionType,
      key,
    );
    result.updated += written;
    result.unmatched += fetched.rows.length - written;
    // Only a complete fetch says anything about what's NOT in the source.
    if (fetched.complete) {
      result.uncovered += await this.markUncovered(
        layer.jurisdictionType,
        layer.fipsPrefix ?? '',
        fetched.rows.map((r) => r.fipsCode),
        key,
      );
    }
  }

  /**
   * Rows this layer owns — its type and its fipsPrefix, the same rows its
   * boundary fetch keys — that a complete fetch of the display source didn't
   * contain: recorded as checked against it, with no display geometry.
   * Scoping by prefix keeps two layers of one type from settling each
   * other's rows. (A row with no fips_code can't be matched by any display
   * source, so it's never touched here.) They
   * aren't drawn, and they no longer make the layer look stale or
   * incomplete on every run.
   */
  private markUncovered(
    type: string,
    prefix: string,
    fetchedFips: string[],
    key: string,
  ): Promise<number> {
    return this.db.$executeRaw`
      UPDATE jurisdictions
         SET display_boundary = NULL, display_source = ${key}
       WHERE type::text = ${type}
         AND boundary IS NOT NULL
         AND left(fips_code, length(${prefix})) = ${prefix}
         AND fips_code <> ALL(${fetchedFips}::text[])
    `;
  }

  /**
   * Whether any row of this type hasn't been checked against this source:
   * never fetched, or fetched from a different one. A row the source
   * doesn't cover is recorded as checked, so it doesn't count.
   */
  private async displayStale(
    type: string,
    prefix: string,
    key: string,
  ): Promise<boolean> {
    const rows = await this.db.$queryRaw<{ stale: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM jurisdictions
         WHERE type::text = ${type}
           AND boundary IS NOT NULL
           AND left(fips_code, length(${prefix})) = ${prefix}
           AND display_source IS DISTINCT FROM ${key}
      ) AS stale
    `;
    return rows?.[0]?.stale ?? true;
  }

  /**
   * One statement per layer. Repaired on the way in (ST_MakeValid, polygons
   * only) so the shapes step can clip and measure without tripping on a
   * self-intersection in the source.
   */
  private async writeDisplay(
    rows: DisplayRow[],
    type: string,
    key: string,
  ): Promise<number> {
    const payload = JSON.stringify(
      rows.map((r) => ({ fips: r.fipsCode, geom: r.geometryGeoJSON })),
    );
    return this.db.$executeRaw`
      UPDATE jurisdictions AS j
      SET display_boundary = ST_Multi(
            ST_CollectionExtract(
              ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(r.geom::text), 4326)),
              3
            )
          )::geography,
          display_source = ${key}
      FROM json_to_recordset(${payload}::json) AS r(fips text, geom json)
      WHERE j.fips_code = r.fips
        -- The layer's own rows only: a code is the Census's within a series,
        -- not across them (#1526).
        AND j.type::text = ${type}
    `;
  }

  /**
   * Partition rows by upsertability then batch-upsert the keyed ones with
   * bounded concurrency. Per-row try/catch — one bad row doesn't abort
   * the batch. Returns the tally for loadAll() to fold into the result.
   */
  private async executeUpserts(
    rows: BoundaryRow[],
  ): Promise<{ upserted: number; failed: number; missingKey: number }> {
    let missingKey = 0;
    const upsertable: BoundaryRow[] = [];
    for (const row of rows) {
      if (!row.fipsCode && !row.ocdId) {
        // Skip silently-undocumented rows — the fetchers should already have
        // logged the gap. Count + move on so the load isn't aborted.
        missingKey++;
      } else {
        upsertable.push(row);
      }
    }

    // Batch the upserts. Each row triggers two roundtrips (Prisma upsert +
    // $executeRaw for PostGIS geometry); a flat sequential loop over 20k+
    // California rows costs minutes. UPSERT_CONCURRENCY parallel rows
    // amortizes the latency without overwhelming the connection pool.
    let upserted = 0;
    let failed = 0;
    for (let i = 0; i < upsertable.length; i += UPSERT_CONCURRENCY) {
      const batch = upsertable.slice(i, i + UPSERT_CONCURRENCY);
      const results = await Promise.all(
        batch.map((row) => this.tryUpsert(row)),
      );
      for (const r of results) {
        if (r.ok) upserted++;
        else failed++;
      }
    }

    return { upserted, failed, missingKey };
  }

  /**
   * One row's upsert with the per-row try/catch the orchestrator relies on.
   * Returns a result tag instead of throwing so `Promise.all` doesn't
   * cascade-cancel the rest of the batch on a single failure.
   */
  private async tryUpsert(
    row: BoundaryRow,
  ): Promise<{ ok: true } | { ok: false }> {
    try {
      await this.upsertBoundary(row);
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `BoundaryLoader: upsert failed for ${row.type} ${row.name}: ${msg}`,
      );
      return { ok: false };
    }
  }

  /**
   * Fan out across TIGER + geoportal layers, keeping each layer's
   * BoundaryRows together, in config order, so they can be written in that
   * order. Each fetcher's `fetch()` already handles its own per-layer error
   * path (returns [] on network failure), so the load doesn't need
   * additional try/catch here — a transient outage in one layer just
   * yields zero rows for that layer.
   */
  private async fetchAll(
    sources: BoundarySourcesConfig,
    ctx: RegionContext,
    only: (layer: BoundaryLayer) => boolean = () => true,
  ): Promise<BoundaryRow[][]> {
    const layers: BoundaryRow[][] = [];

    for (const layer of (sources.tigerLayers ?? []).filter(only)) {
      layers.push(
        await this.tigerFetcher.fetch(layer, ctx, sources.ocdIdPrefix),
      );
    }
    for (const layer of (sources.geoportalLayers ?? []).filter(only)) {
      layers.push(
        await this.geoportalFetcher.fetch(layer, ctx, sources.ocdIdPrefix),
      );
    }

    return layers;
  }

  /**
   * Find-or-create the jurisdiction this row describes, returning its id.
   *
   * Matches on EITHER unique key, FIPS first. Keying on FIPS alone is what
   * broke every district layer in production (#1118): the rows were seeded
   * with one FIPS convention and the fetcher builds another, while both
   * agree on the OCD-ID.
   *
   *   seeded    fips_code = '06SD001'      ocd_id = '.../sldu:1'
   *   fetched   fipsCode  = 'sldu-06001'   ocdId  = '.../sldu:1'
   *
   * The FIPS lookup missed, so the old code took its `create` branch, and
   * the create died on `Unique constraint failed on the fields: (ocd_id)`.
   * 173 jurisdictions — every congressional, senate and assembly district —
   * kept `updated_at = 2026-07-13` and never received geometry, so
   * address-to-district resolution had nothing to match against.
   *
   * On an OCD-ID match the source's FIPS is written onto the row, so the
   * next load matches on the first lookup instead of repeating this path.
   * That write cannot violate the FIPS unique constraint: reaching it means
   * the lookup above already proved no row holds `row.fipsCode`.
   */
  private async resolveJurisdictionId(row: BoundaryRow): Promise<string> {
    if (!row.fipsCode && !row.ocdId) {
      // Defensive — executeUpserts() already filtered these out as missingKey.
      throw new Error(
        `BoundaryRow ${row.name} has no fipsCode or ocdId — upsert refused`,
      );
    }

    const shared = this.identityFields(row);
    const existing = await this.findByEitherKey(row);
    if (!existing) return this.createOrAdoptConcurrentRow(row);

    await this.db.jurisdiction.update({
      where: { id: existing.id },
      // Matched by a key other than the source's FIPS (its OCD-ID, or its
      // code before the layer had a prefix): adopt the source's FIPS so the
      // next load matches on the first lookup. This cannot violate the FIPS
      // unique constraint: findByEitherKey() only reaches the other lookups
      // after proving no row holds row.fipsCode.
      data:
        existing.matchedBy !== 'fips' && row.fipsCode
          ? { ...shared, fipsCode: row.fipsCode }
          : shared,
    });
    return existing.id;
  }

  /** The non-key columns every match/create path writes identically. */
  private identityFields(row: BoundaryRow) {
    return {
      name: row.name,
      type: row.type,
      level: row.level,
      stateCode: row.stateCode,
      // The days the map is in effect, as its layer says now (#1494).
      validFrom: row.validFrom ? new Date(`${row.validFrom}T00:00:00Z`) : null,
      validUntil: row.validUntil
        ? new Date(`${row.validUntil}T00:00:00Z`)
        : null,
    };
  }

  /**
   * Look the jurisdiction up by FIPS, then by OCD-ID, then by its code
   * before its layer had a prefix, reporting which key hit.
   *
   * The caller needs `matchedBy` to decide whether to reconcile the FIPS key,
   * so this cannot collapse into a single `OR` query.
   *
   * A match is only ever a row of the row's own type (#1526). The Census
   * numbers its series independently, so a city and a school district can
   * share a code; matching across types let the second layer loaded rename
   * and redraw the first's row, and ten California cities became school
   * districts. A key held by another type is refused, loudly, instead.
   */
  private async findByEitherKey(
    row: BoundaryRow,
  ): Promise<{ id: string; matchedBy: 'fips' | 'ocd' | 'unprefixed' } | null> {
    if (row.fipsCode) {
      const byFips = await this.db.jurisdiction.findUnique({
        where: { fipsCode: row.fipsCode },
        select: { id: true, type: true, name: true, vintage: true },
      });
      if (byFips) {
        return { id: sameType(row, byFips, 'fipsCode'), matchedBy: 'fips' };
      }
    }

    if (row.ocdId) {
      // Of this map only (#1494): another map of the same districts shares
      // the OCD id, legitimately.
      const byOcd = await this.db.jurisdiction.findUnique({
        where: { ocdId_vintage: { ocdId: row.ocdId, vintage: vintageOf(row) } },
        select: { id: true, type: true, name: true, vintage: true },
      });
      if (byOcd) return { id: sameType(row, byOcd, 'ocdId'), matchedBy: 'ocd' };
    }

    if (row.unprefixedFipsCode) {
      // Of this type only: another type may hold the bare code, legitimately.
      const byBareCode = await this.db.jurisdiction.findFirst({
        where: {
          fipsCode: row.unprefixedFipsCode,
          type: row.type,
          vintage: vintageOf(row),
        },
        select: { id: true },
      });
      if (byBareCode) return { id: byBareCode.id, matchedBy: 'unprefixed' };
    }

    return null;
  }

  /**
   * Create the jurisdiction, adopting the row a concurrent worker created
   * first if we lose that race.
   *
   * `findUnique` + `create` is not atomic the way the single `upsert`
   * statement it replaced was, and executeUpserts() runs UPSERT_CONCURRENCY
   * rows in parallel — so two rows sharing a key can both miss the lookups
   * and both attempt an insert. The loser gets a unique-constraint error
   * about a row that now exists and is perfectly usable.
   *
   * Re-resolving once turns that into the update it should have been.
   * Without it the row is only logged as failed and left without geometry —
   * the same silent-gap failure mode as #1118 itself.
   */
  private async createOrAdoptConcurrentRow(row: BoundaryRow): Promise<string> {
    const shared = this.identityFields(row);
    try {
      const created = await this.db.jurisdiction.create({
        data: {
          ...shared,
          fipsCode: row.fipsCode ?? null,
          ocdId: row.ocdId ?? null,
          vintage: vintageOf(row),
        },
        select: { id: true },
      });
      return created.id;
    } catch (err) {
      const existing = await this.findByEitherKey(row);
      if (!existing) throw err;
      await this.db.jurisdiction.update({
        where: { id: existing.id },
        data: shared,
      });
      return existing.id;
    }
  }

  /**
   * Idempotent upsert of a single boundary row.
   *
   * Identity resolution lives in resolveJurisdictionId(); this method owns
   * the geometry write that Prisma cannot express.
   *
   * PostGIS geometry write is a separate $executeRaw — Prisma can't emit
   * ST_Multi / ST_GeomFromGeoJSON. ST_Multi wraps Polygon → MultiPolygon
   * to match the `geography(MultiPolygon, 4326)` column type; TIGER + most
   * ArcGIS sources return single-Polygon features for sub-state divisions,
   * but counties / districts / special districts can return MultiPolygons
   * (islands, gerrymandered shapes), so we always normalize.
   */
  private async upsertBoundary(row: BoundaryRow): Promise<void> {
    const id = await this.resolveJurisdictionId(row);

    // Tagged-template $executeRaw — Prisma escapes the JSON parameter, so
    // there's no injection surface even though we're constructing geometry
    // SQL. ::text cast is required because $executeRaw infers string
    // parameters as jsonb by default for the ST_GeomFromGeoJSON overload
    // resolution, but ST_GeomFromGeoJSON wants text input.
    //
    // The `id` column is `text` in Postgres (Prisma's default for `String
    // @id @default(uuid())` without `@db.Uuid`) — do NOT cast ${id} to ::uuid
    // or Postgres rejects with `operator does not exist: text = uuid`.
    const geojson = JSON.stringify(row.geometryGeoJSON);
    await this.db.$executeRaw`
      UPDATE jurisdictions
      SET boundary = ST_Multi(ST_GeomFromGeoJSON(${geojson}::text))
      WHERE id = ${id}
    `;
  }
}

/** One log line for the display step, naming only what happened. */
function displaySummary(result: DisplayLoadResult): string {
  const parts = [
    `display geometry for ${result.updated} jurisdictions`,
    `${result.current} layer(s) already current`,
  ];
  if (result.unmatched) {
    parts.push(`${result.unmatched} display features matched no jurisdiction`);
  }
  if (result.uncovered) {
    parts.push(
      `${result.uncovered} jurisdiction(s) not covered by their display source`,
    );
  }
  if (result.failedLayers) parts.push(`${result.failedLayers} layer(s) failed`);
  if (result.ambiguousLayers) {
    parts.push(`${result.ambiguousLayers} layer(s) left out as ambiguous`);
  }
  return `BoundaryLoader: ${parts.join(', ')}.`;
}

/**
 * The matched row's id, or an error when it's another type's (#1526): a key
 * shared across types means two jurisdictions, never one to overwrite.
 */
/** A layer's map, by type: 'CONGRESSIONAL_DISTRICT:ab-604' (#1494). */
/** A configured boundary layer of either kind. */
type BoundaryLayer = TigerLayerConfig | GeoportalLayerConfig;

function layersOf(sources: BoundarySourcesConfig): BoundaryLayer[] {
  return [...(sources.tigerLayers ?? []), ...(sources.geoportalLayers ?? [])];
}

function mapKeyOf(layer: {
  jurisdictionType: string;
  vintage?: string;
}): string {
  return `${layer.jurisdictionType}:${layer.vintage ?? ''}`;
}

/** A row's map: '' where its layer has one (#1494). */
function vintageOf(row: BoundaryRow): string {
  return row.vintage ?? '';
}

function sameType(
  row: BoundaryRow,
  match: { id: string; type: string; name: string; vintage?: string },
  key: 'fipsCode' | 'ocdId',
): string {
  if ((match.vintage ?? '') !== vintageOf(row)) {
    // A code is one map's (#1494): two maps sharing one would redraw each
    // other's districts.
    throw new Error(
      `${key} ${String(row[key])} of ${row.type} ${row.name} (map '${vintageOf(row)}') is held by map '${match.vintage ?? ''}' — ` +
        'give one layer a distinct fipsPrefix',
    );
  }
  if (match.type === row.type) return match.id;
  throw new Error(
    `${key} ${String(row[key])} of ${row.type} ${row.name} is held by ${match.type} ${match.name} — ` +
      'two jurisdictions sharing a code; give one layer a distinct fipsPrefix',
  );
}
