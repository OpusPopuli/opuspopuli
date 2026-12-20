/**
 * BoundaryLoaderService integration tests.
 *
 * These complement the unit tests at
 * apps/backend/src/apps/region/src/domains/boundary-loader.service.spec.ts —
 * the unit tests mock `DbService` so the actual SQL never executes, which
 * caused a real bug to slip past 32 green tests: the original `upsertBoundary`
 * `$executeRaw` cast `${id}` to `::uuid`, but Prisma stores
 * `String @id @default(uuid())` columns as `text` by default, so every
 * upsert at boot-time failed with `operator does not exist: text = uuid`.
 *
 * The cases below exercise the REAL Prisma raw query path against
 * `postgres_test` (gated by `assertTestDatabase()`). Any future change
 * that breaks the PostGIS upsert or the parameter cast surface will be
 * caught here before it ships.
 *
 * Fetcher behavior is still mocked (we don't want network IO during the
 * integration suite); the focus is the loader's persistence layer + the
 * orchestration over real DB state.
 *
 * See opuspopuli#804.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Test, TestingModule } from '@nestjs/testing';
import { DbService } from '@opuspopuli/relationaldb-provider';
import {
  PluginRegistryService,
  type IRegionPlugin,
  type BoundarySourcesConfig,
} from '@opuspopuli/region-provider';
import { BoundaryLoaderService } from '../../../src/apps/region/src/domains/boundary-loader.service';
import type { BoundaryRow } from '../../../src/apps/region/src/domains/boundary-loader.service';
import { TigerFetcher } from '../../../src/apps/region/src/domains/boundary-fetchers/tiger.fetcher';
import { GeoportalFetcher } from '../../../src/apps/region/src/domains/boundary-fetchers/geoportal.fetcher';
import { ShapesBuilderService } from '../../../src/apps/region/src/domains/shapes/shapes-builder.service';
import { ShapesPublisherService } from '../../../src/apps/region/src/domains/shapes/shapes-publisher.service';
import { cleanDatabase, disconnectDatabase, getDbService } from '../utils';

// ---------------------------------------------------------------------------
// Shared fixtures
// ---------------------------------------------------------------------------

const SAMPLE_GEOJSON = {
  type: 'Polygon',
  coordinates: [
    [
      [-122.3, 37.7],
      [-122.3, 37.8],
      [-122.2, 37.8],
      [-122.2, 37.7],
      [-122.3, 37.7],
    ],
  ],
};

const MULTIPOLYGON_GEOJSON = {
  type: 'MultiPolygon',
  coordinates: [
    [
      [
        [-122.3, 37.7],
        [-122.3, 37.8],
        [-122.2, 37.8],
        [-122.2, 37.7],
        [-122.3, 37.7],
      ],
    ],
    [
      [
        [-122.5, 37.6],
        [-122.5, 37.7],
        [-122.4, 37.7],
        [-122.4, 37.6],
        [-122.5, 37.6],
      ],
    ],
  ],
};

// SAMPLE_SOURCES MUST include at least one tigerLayer and one geoportalLayer
// — otherwise the loader's fetchAll() iterates over empty arrays and never
// dispatches to the mocked fetchers, and every test asserting upserted=1
// fails with upserted=0. The layer configs are only used by the loader to
// decide which fetcher to call; per-row content comes from the fetcher
// mocks each test sets up individually.
const SAMPLE_SOURCES: BoundarySourcesConfig = {
  ocdIdPrefix: 'ocd-division/country:us/state:ca',
  tigerLayers: [
    {
      layer: 'State_County/MapServer/1',
      outFields: 'GEOID,NAME',
      jurisdictionType: 'COUNTY',
      level: 'COUNTY',
      nameField: 'NAME',
    },
  ],
  geoportalLayers: [
    {
      url: 'https://example.gov/x/FeatureServer/0',
      outFields: 'OBJECTID,Name',
      jurisdictionType: 'FIRE_DISTRICT',
      level: 'DISTRICT',
      nameField: 'Name',
    },
  ],
};

function buildPlugin(
  boundarySources?: BoundarySourcesConfig,
): jest.Mocked<IRegionPlugin> {
  return {
    getName: jest.fn().mockReturnValue('california'),
    getVersion: jest.fn().mockReturnValue('1.0.0-declarative'),
    getRegionInfo: jest.fn().mockReturnValue({
      id: 'california',
      name: 'California',
      description: 'CA',
      timezone: 'America/Los_Angeles',
      fipsCode: '06',
      stateCode: 'CA',
    }),
    getSupportedDataTypes: jest.fn().mockReturnValue([]),
    fetchPropositions: jest.fn(),
    fetchMeetings: jest.fn(),
    fetchRepresentatives: jest.fn(),
    initialize: jest.fn(),
    healthCheck: jest.fn(),
    destroy: jest.fn(),
    getBoundarySources: jest.fn().mockReturnValue(boundarySources),
  } as unknown as jest.Mocked<IRegionPlugin>;
}

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

describe('BoundaryLoaderService — integration (#804)', () => {
  let service: BoundaryLoaderService;
  let db: DbService;
  let mockRegistry: { getActive: jest.Mock };
  let mockTigerFetcher: { fetch: jest.Mock; fetchDisplay: jest.Mock };
  let mockGeoportalFetcher: { fetch: jest.Mock };

  beforeAll(async () => {
    db = await getDbService();
  });

  beforeEach(async () => {
    await cleanDatabase();

    mockRegistry = { getActive: jest.fn() };
    mockTigerFetcher = {
      fetch: jest.fn().mockResolvedValue([]),
      fetchDisplay: jest.fn().mockResolvedValue(null),
    };
    mockGeoportalFetcher = { fetch: jest.fn().mockResolvedValue([]) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BoundaryLoaderService,
        { provide: DbService, useValue: db },
        { provide: PluginRegistryService, useValue: mockRegistry },
        { provide: TigerFetcher, useValue: mockTigerFetcher },
        { provide: GeoportalFetcher, useValue: mockGeoportalFetcher },
        // Real builder: these sources name no displayProjection, so it skips.
        ShapesBuilderService,
        // Real publisher with no storage: it reports `no-storage` and never
        // writes to the dev stack's buckets (see shapes-publisher.integration).
        ShapesPublisherService,
        { provide: 'STORAGE_PROVIDER', useValue: null },
      ],
    }).compile();

    service = module.get<BoundaryLoaderService>(BoundaryLoaderService);
  });

  afterAll(async () => {
    await disconnectDatabase();
  });

  // ---------------------------------------------------------------------
  // Persistence: the SQL path that the mock-based unit tests can't reach.
  // ---------------------------------------------------------------------

  describe('a second map of the same districts (#1494)', () => {
    const OCD = 'ocd-division/country:us/state:ca/cd:1';
    const AB604_URL = 'https://gis.example.gov/AB_604/FeatureServer/0';
    const MAPS: BoundarySourcesConfig = {
      ocdIdPrefix: 'ocd-division/country:us/state:ca',
      tigerLayers: [
        {
          layer: 'Legislative/MapServer',
          outFields: 'GEOID,NAME,CD119',
          jurisdictionType: 'CONGRESSIONAL_DISTRICT',
          level: 'FEDERAL',
          nameField: 'NAME',
          fipsPrefix: 'cd-',
          validUntil: '2027-01-03',
        },
      ],
      geoportalLayers: [
        {
          url: AB604_URL,
          outFields: 'DISTRICT',
          jurisdictionType: 'CONGRESSIONAL_DISTRICT',
          level: 'FEDERAL',
          nameField: 'DISTRICT',
          fipsPrefix: 'ab604-cd-',
          vintage: 'ab-604',
          validFrom: '2027-01-03',
          drawn: true,
        },
      ],
    };
    const district = (over: Partial<BoundaryRow>): BoundaryRow => ({
      name: 'Congressional District 1',
      type: 'CONGRESSIONAL_DISTRICT',
      level: 'FEDERAL',
      stateCode: 'CA',
      ocdId: OCD,
      geometryGeoJSON: SAMPLE_GEOJSON,
      ...over,
    });
    const OLD = district({ fipsCode: 'cd-0601', validUntil: '2027-01-03' });
    const NEW = district({
      fipsCode: 'ab604-cd-1',
      vintage: 'ab-604',
      validFrom: '2027-01-03',
    });

    beforeEach(() => {
      mockRegistry.getActive.mockReturnValue(buildPlugin(MAPS));
      mockTigerFetcher.fetch.mockResolvedValue([OLD]);
      mockGeoportalFetcher.fetch.mockResolvedValue([NEW]);
    });

    it('loads both under one OCD id, each with its days and its own map', async () => {
      const result = await service.loadAll();

      expect(result.counts.upserted).toBe(2);
      const rows = await db.jurisdiction.findMany({
        where: { ocdId: OCD },
        select: {
          vintage: true,
          fipsCode: true,
          validFrom: true,
          validUntil: true,
        },
        orderBy: { vintage: 'asc' },
      });
      expect(rows).toEqual([
        {
          vintage: '',
          fipsCode: 'cd-0601',
          validFrom: null,
          validUntil: new Date('2027-01-03T00:00:00Z'),
        },
        {
          vintage: 'ab-604',
          fipsCode: 'ab604-cd-1',
          validFrom: new Date('2027-01-03T00:00:00Z'),
          validUntil: null,
        },
      ]);
    });

    it('draws the new map from its own geometry, and only its rows', async () => {
      await service.loadAll();

      const drawn = await db.$queryRaw<
        { vintage: string; drawn: boolean; source: string | null }[]
      >`
        SELECT vintage, display_boundary IS NOT NULL AS drawn,
               display_source AS source
          FROM jurisdictions WHERE ocd_id = ${OCD} ORDER BY vintage
      `;
      expect(drawn).toEqual([
        { vintage: '', drawn: false, source: null },
        { vintage: 'ab-604', drawn: true, source: `${AB604_URL}#drawn` },
      ]);
    });

    it('loads a map newly configured beside one already loaded, unforced', async () => {
      // The 119th map alone, as a node had it before AB 604 was configured.
      mockGeoportalFetcher.fetch.mockResolvedValueOnce([]);
      await service.loadAll();
      expect(
        await db.jurisdiction.count({ where: { vintage: 'ab-604' } }),
      ).toBe(0);

      mockTigerFetcher.fetch.mockClear();
      mockGeoportalFetcher.fetch.mockClear();
      const second = await service.loadAll();

      expect(second.skipped).toBeUndefined();
      // Only the missing map's layer: the loaded one isn't fetched again, so
      // a source that is down costs one layer a day, not a full reload.
      expect(mockTigerFetcher.fetch).not.toHaveBeenCalled();
      expect(mockGeoportalFetcher.fetch).toHaveBeenCalledTimes(1);
      expect(
        await db.jurisdiction.count({ where: { vintage: 'ab-604' } }),
      ).toBe(1);
      // And once both are in, an unforced load skips as before.
      const third = await service.loadAll();
      expect(third.skipped).toBe('already-populated');
    });
  });

  describe('a county enabled after the first load (#1607)', () => {
    // Every county's supervisorial districts share one type and no map name,
    // so keyed on type:vintage, Sonoma's loaded rows made Napa's look loaded.
    const countySources = (county: string, url: string) => ({
      ocdIdPrefix: `ocd-division/country:us/state:ca/county:${county}`,
      geoportalLayers: [
        {
          url,
          outFields: 'DIST',
          jurisdictionType: 'COUNTY_SUPERVISOR_DISTRICT',
          level: 'COUNTY',
          nameField: 'DIST',
          fipsPrefix: `sup-${county}-`,
        },
      ],
    });
    const SONOMA_URL = 'https://gis.example.gov/sonoma/FeatureServer/0';
    const NAPA_URL = 'https://gis.example.gov/napa/FeatureServer/0';
    const supervisor = (county: string): BoundaryRow => ({
      name: `${county} Supervisorial District 1`,
      type: 'COUNTY_SUPERVISOR_DISTRICT',
      level: 'COUNTY',
      stateCode: 'CA',
      fipsCode: `sup-${county}-1`,
      ocdId: `ocd-division/country:us/state:ca/county:${county}/supervisorial_district:1`,
      geometryGeoJSON: SAMPLE_GEOJSON,
    });
    const enableCounty = (county: string, fipsCode: string, url: string) =>
      db.regionPlugin.create({
        data: {
          name: `california-${county}`,
          displayName: county,
          version: '1.0.0',
          enabled: true,
          parentRegionId: 'california',
          fipsCode,
          config: {
            fipsCode,
            stateCode: 'CA',
            boundarySources: countySources(county, url),
          },
        },
      });

    beforeEach(() => {
      mockRegistry.getActive.mockReturnValue(buildPlugin(SAMPLE_SOURCES));
      mockGeoportalFetcher.fetch.mockImplementation(
        async (layer: { url: string }) =>
          layer.url === SONOMA_URL
            ? [supervisor('sonoma')]
            : layer.url === NAPA_URL
              ? [supervisor('napa')]
              : [],
      );
    });

    it("loads the new county's layer alone, unforced, then skips", async () => {
      await enableCounty('sonoma', '06097', SONOMA_URL);
      await service.loadAll();
      expect(
        await db.jurisdiction.count({
          where: { type: 'COUNTY_SUPERVISOR_DISTRICT' },
        }),
      ).toBe(1);

      await enableCounty('napa', '06055', NAPA_URL);
      mockTigerFetcher.fetch.mockClear();
      mockGeoportalFetcher.fetch.mockClear();
      const second = await service.loadAll();

      expect(second.skipped).toBeUndefined();
      // Napa's layer only: not the state's layers, not Sonoma's.
      expect(mockTigerFetcher.fetch).not.toHaveBeenCalled();
      expect(mockGeoportalFetcher.fetch).toHaveBeenCalledTimes(1);
      expect(mockGeoportalFetcher.fetch.mock.calls[0][0]).toMatchObject({
        url: NAPA_URL,
      });
      expect(
        await db.jurisdiction.count({ where: { fipsCode: 'sup-napa-1' } }),
      ).toBe(1);

      const third = await service.loadAll();
      expect(third.skipped).toBe('already-populated');
    });
  });

  describe('upsertBoundary persistence', () => {
    function buildRow(overrides: Partial<BoundaryRow> = {}): BoundaryRow {
      return {
        name: 'Alameda County',
        type: 'COUNTY',
        level: 'COUNTY',
        stateCode: 'CA',
        fipsCode: '06001',
        ocdId: 'ocd-division/country:us/state:ca/county:alameda_county',
        geometryGeoJSON: SAMPLE_GEOJSON,
        ...overrides,
      };
    }

    it('writes a row and lands a PostGIS MultiPolygon geometry (catches ::uuid type-cast regression)', async () => {
      mockRegistry.getActive.mockReturnValue(buildPlugin(SAMPLE_SOURCES));
      mockTigerFetcher.fetch.mockResolvedValueOnce([buildRow()]);

      const result = await service.loadAll();

      expect(result.counts.upserted).toBe(1);
      expect(result.counts.failed).toBe(0);
      expect(result.ok).toBe(true);

      const rows = await db.$queryRaw<
        { id: string; name: string; geom_type: string; srid: number }[]
      >`
        SELECT id, name,
               ST_GeometryType(boundary::geometry) AS geom_type,
               ST_SRID(boundary::geometry) AS srid
        FROM jurisdictions
        WHERE fips_code = ${'06001'}
      `;
      expect(rows).toHaveLength(1);
      // PostGIS reports the geometry type after ST_Multi wrapping. A
      // single-polygon GeoJSON should land as ST_MultiPolygon.
      expect(rows[0].geom_type).toBe('ST_MultiPolygon');
      // SRID 4326 (WGS84) is the column constraint; verifies the
      // ST_GeomFromGeoJSON → ::geography flow preserves the spatial ref.
      expect(Number(rows[0].srid)).toBe(4326);
      expect(rows[0].name).toBe('Alameda County');
    });

    it('upserts a MultiPolygon GeoJSON unchanged (ST_Multi is a no-op on already-multi geometries)', async () => {
      mockRegistry.getActive.mockReturnValue(buildPlugin(SAMPLE_SOURCES));
      mockTigerFetcher.fetch.mockResolvedValueOnce([
        buildRow({
          name: 'Catalina Island District',
          geometryGeoJSON: MULTIPOLYGON_GEOJSON,
        }),
      ]);

      const result = await service.loadAll();

      expect(result.counts.upserted).toBe(1);
      const rows = await db.$queryRaw<{ num_geometries: number }[]>`
        SELECT ST_NumGeometries(boundary::geometry) AS num_geometries
        FROM jurisdictions
        WHERE name = ${'Catalina Island District'}
      `;
      expect(rows).toHaveLength(1);
      expect(Number(rows[0].num_geometries)).toBe(2);
    });

    it('is idempotent on the fipsCode key — second loadAll updates, never duplicates', async () => {
      mockRegistry.getActive.mockReturnValue(buildPlugin(SAMPLE_SOURCES));
      const row = buildRow();

      // First load — populates.
      mockTigerFetcher.fetch.mockResolvedValueOnce([row]);
      const first = await service.loadAll();
      expect(first.counts.upserted).toBe(1);

      // Second load with force=true and an updated name — should update,
      // not insert.
      mockTigerFetcher.fetch.mockResolvedValueOnce([
        { ...row, name: 'Alameda County (updated)' },
      ]);
      const second = await service.loadAll({ force: true });
      expect(second.counts.upserted).toBe(1);

      const all = await db.jurisdiction.findMany({
        where: { fipsCode: '06001' },
        select: { id: true, name: true },
      });
      expect(all).toHaveLength(1);
      expect(all[0].name).toBe('Alameda County (updated)');
    });

    it('falls back to the ocdId unique key when fipsCode is omitted', async () => {
      mockRegistry.getActive.mockReturnValue(buildPlugin(SAMPLE_SOURCES));
      mockGeoportalFetcher.fetch.mockResolvedValueOnce([
        buildRow({
          fipsCode: undefined,
          name: 'Berkeley Fire Department',
          type: 'FIRE_DISTRICT',
          level: 'DISTRICT',
          ocdId:
            'ocd-division/country:us/state:ca/fire_district:berkeley_fire_department',
        }),
      ]);

      const result = await service.loadAll();

      expect(result.counts.upserted).toBe(1);
      const row = await db.jurisdiction.findUnique({
        where: {
          ocdId_vintage: {
            ocdId:
              'ocd-division/country:us/state:ca/fire_district:berkeley_fire_department',
            vintage: '',
          },
        },
      });
      expect(row).not.toBeNull();
      expect(row?.fipsCode).toBeNull();
      expect(row?.type).toBe('FIRE_DISTRICT');
    });

    it('counts missingKey rows (no fipsCode AND no ocdId) without an upsert attempt', async () => {
      mockRegistry.getActive.mockReturnValue(buildPlugin(SAMPLE_SOURCES));
      mockTigerFetcher.fetch.mockResolvedValueOnce([
        buildRow({ fipsCode: undefined, ocdId: undefined }),
      ]);

      const result = await service.loadAll();

      expect(result.counts.upserted).toBe(0);
      expect(result.counts.missingKey).toBe(1);
      expect(result.counts.failed).toBe(0);
      const count = await db.jurisdiction.count();
      expect(count).toBe(0);
    });

    it('continues past per-row upsert failures and reports failed/ok correctly', async () => {
      mockRegistry.getActive.mockReturnValue(buildPlugin(SAMPLE_SOURCES));
      // Two rows. First has a deliberately malformed GeoJSON — ST_GeomFromGeoJSON
      // rejects it, the row counts as `failed`, and the second row still lands.
      // Each row needs a distinct ocdId — buildRow's default fills in
      // 'alameda_county', so without overriding, the Bad Row's failed-but-
      // committed Prisma upsert claims that ocd_id and the Good Row's upsert
      // hits a unique-constraint violation instead of succeeding.
      //
      // Production-level concern (follow-up, not this test's job): the
      // current loader inserts via Prisma BEFORE the $executeRaw geometry
      // write, so a geometry failure leaves a half-committed row in the DB.
      // The right fix is to wrap both writes in one transaction. Tracked as
      // a post-MVP follow-up.
      mockTigerFetcher.fetch.mockResolvedValueOnce([
        buildRow({
          name: 'Bad Row',
          fipsCode: '06099',
          ocdId: 'ocd-division/country:us/state:ca/county:bad_county',
          geometryGeoJSON: { type: 'NotARealType', coordinates: 'broken' },
        }),
        buildRow({
          name: 'Good Row',
          fipsCode: '06097',
          ocdId: 'ocd-division/country:us/state:ca/county:good_county',
        }),
      ]);

      const result = await service.loadAll();

      expect(result.counts.upserted).toBe(1);
      expect(result.counts.failed).toBe(1);
      // ok=false on any per-row failure — that's the operator-facing alarm
      // signal the GraphQL model surfaces (see model description).
      expect(result.ok).toBe(false);

      const good = await db.jurisdiction.findUnique({
        where: { fipsCode: '06097' },
      });
      expect(good).not.toBeNull();
    });
  });

  // ---------------------------------------------------------------------
  // Orchestration: skip paths against a real (empty / populated) DB.
  // ---------------------------------------------------------------------

  describe('loadAll() skip behavior against real DB', () => {
    it('does NOT skip when jurisdictions exist without boundaries (#1107)', async () => {
      // The regression this suite previously encoded as correct. Region plugin
      // seeding creates identity — name, fips_code, type — with no geometry.
      // Gating on `jurisdiction.count()` meant any seeded node skipped the load
      // forever: production sat at 231 jurisdictions and 0 boundaries, logging
      // "already loaded" on every boot, while jurisdiction-resolution ran
      // containment queries against an empty column.
      await db.jurisdiction.create({
        data: {
          name: 'Identity Only County',
          type: 'COUNTY',
          level: 'COUNTY',
          stateCode: 'CA',
          fipsCode: '06091',
        },
      });
      mockRegistry.getActive.mockReturnValue(buildPlugin(SAMPLE_SOURCES));
      mockTigerFetcher.fetch.mockResolvedValueOnce([]);

      const result = await service.loadAll();

      expect(result.skipped).toBeUndefined();
    });

    it('skips with already-populated when a boundary is already loaded and force is unset', async () => {
      // Pre-seed one row WITH geometry so the geometry-aware gate trips.
      // The boundary has to go in by raw SQL — Prisma models the column as
      // Unsupported(), so the typed client cannot write it.
      const seeded = await db.jurisdiction.create({
        data: {
          name: 'Seeded County',
          type: 'COUNTY',
          level: 'COUNTY',
          stateCode: 'CA',
          fipsCode: '06099',
        },
      });
      await db.$executeRaw`
        UPDATE jurisdictions
        SET boundary = ST_GeogFromText('MULTIPOLYGON(((-120 39, -120 40, -119 40, -119 39, -120 39)))')
        WHERE id = ${seeded.id}
      `;
      mockRegistry.getActive.mockReturnValue(buildPlugin(SAMPLE_SOURCES));
      mockTigerFetcher.fetch.mockResolvedValueOnce([
        // Should never be reached — skip fires first.
        {
          name: 'Should Not Land',
          type: 'COUNTY',
          level: 'COUNTY',
          stateCode: 'CA',
          fipsCode: '06001',
          ocdId: 'ocd-division/country:us/state:ca/county:should_not_land',
          geometryGeoJSON: SAMPLE_GEOJSON,
        },
      ]);

      const result = await service.loadAll();

      expect(result.skipped).toBe('already-populated');
      expect(result.counts.existing).toBe(1);
      // Fetchers must not have been called — the skip short-circuits before
      // fetchAll().
      expect(mockTigerFetcher.fetch).not.toHaveBeenCalled();

      const finalCount = await db.jurisdiction.count();
      expect(finalCount).toBe(1);
    });
  });

  // ---------------------------------------------------------------------
  // #1526: a city and a school district sharing a Census code.
  // ---------------------------------------------------------------------

  describe('codes shared across types (#1526)', () => {
    const OCD_CLOVERDALE =
      'ocd-division/country:us/state:ca/place:cloverdale_city';

    /** The repair migration, run as the migration runs it. */
    async function runRepairMigration() {
      const sql = readFileSync(
        join(
          __dirname,
          '../../../../../packages/relationaldb-provider/prisma/migrations/20261203120000_release_place_ocd_ids_from_school_districts/migration.sql',
        ),
        'utf8',
      );
      const statement = sql
        .split('\n')
        .filter((line) => !line.trim().startsWith('--'))
        .join('\n')
        .trim();
      await db.$executeRawUnsafe(statement);
    }

    const sources: BoundarySourcesConfig = {
      ocdIdPrefix: 'ocd-division/country:us/state:ca',
      // As the region config now orders them: school layers, then places.
      tigerLayers: [
        {
          layer: 'School/MapServer',
          outFields: 'GEOID,NAME',
          jurisdictionType: 'SCHOOL_DISTRICT_HIGH',
          level: 'DISTRICT',
          nameField: 'NAME',
          fipsPrefix: 'scsd-',
        },
        {
          layer: 'Places_CouSub_ConCity_SubMCD/MapServer',
          outFields: 'GEOID,NAME',
          jurisdictionType: 'CITY',
          level: 'MUNICIPAL',
          nameField: 'NAME',
          ocdIdSegment: '/place:${name}',
        },
      ],
      geoportalLayers: SAMPLE_SOURCES.geoportalLayers,
    };

    const school: BoundaryRow = {
      name: 'Fortuna Union High School District',
      type: 'SCHOOL_DISTRICT_HIGH',
      level: 'DISTRICT',
      stateCode: 'CA',
      fipsCode: 'scsd-0614190',
      unprefixedFipsCode: '0614190',
      geometryGeoJSON: SAMPLE_GEOJSON,
    };
    const city: BoundaryRow = {
      name: 'Cloverdale city',
      type: 'CITY',
      level: 'MUNICIPAL',
      stateCode: 'CA',
      fipsCode: '0614190',
      ocdId: OCD_CLOVERDALE,
      geometryGeoJSON: MULTIPOLYGON_GEOJSON,
    };

    /**
     * The row a school district took over (created as the city, now the
     * school), beside an ordinary school row still under its bare code.
     */
    async function seedTakenOverRow() {
      await db.jurisdiction.create({
        data: {
          name: otherSchool.name,
          type: 'SCHOOL_DISTRICT_HIGH',
          level: 'DISTRICT',
          stateCode: 'CA',
          fipsCode: '0630450',
        },
      });
      return db.jurisdiction.create({
        data: {
          name: 'Fortuna Union High School District',
          type: 'SCHOOL_DISTRICT_HIGH',
          level: 'DISTRICT',
          stateCode: 'CA',
          fipsCode: '0614190',
          ocdId: OCD_CLOVERDALE,
        },
      });
    }

    /** An ordinary school row, written before its layer had a prefix. */
    const otherSchool: BoundaryRow = {
      ...school,
      name: 'Petaluma Joint Union High School District',
      fipsCode: 'scsd-0630450',
      unprefixedFipsCode: '0630450',
    };

    function loadInConfigOrder() {
      mockRegistry.getActive.mockReturnValue(buildPlugin(sources));
      mockTigerFetcher.fetch
        .mockResolvedValueOnce([school, otherSchool])
        .mockResolvedValueOnce([city]);
      return service.loadAll({ force: true });
    }

    it('the repair and one load give back two jurisdictions, each with its own geometry, and rename the ordinary school rows in place', async () => {
      const takenOver = await seedTakenOverRow();
      const ordinary = await db.jurisdiction.findFirstOrThrow({
        where: { fipsCode: '0630450' },
      });
      await runRepairMigration();

      const result = await loadInConfigOrder();

      expect(result.counts.failed).toBe(0);
      // The ordinary school row, renamed in place: not a second row beside it.
      expect(
        await db.jurisdiction.findMany({
          where: { name: otherSchool.name },
          select: { id: true, fipsCode: true },
        }),
      ).toEqual([{ id: ordinary.id, fipsCode: 'scsd-0630450' }]);

      const rows = await db.jurisdiction.findMany({
        where: { name: { not: otherSchool.name } },
        orderBy: { type: 'asc' },
        select: {
          id: true,
          type: true,
          name: true,
          fipsCode: true,
          ocdId: true,
        },
      });
      expect(rows).toEqual([
        {
          id: expect.any(String),
          type: 'CITY',
          name: 'Cloverdale city',
          fipsCode: '0614190',
          ocdId: OCD_CLOVERDALE,
        },
        {
          // The same row, so every reference to it still means this school.
          id: takenOver.id,
          type: 'SCHOOL_DISTRICT_HIGH',
          name: 'Fortuna Union High School District',
          fipsCode: 'scsd-0614190',
          ocdId: null,
        },
      ]);
      const parts = await db.$queryRaw<{ type: string; parts: number }[]>`
        SELECT type::text AS type, ST_NumGeometries(boundary::geometry)::int AS parts
          FROM jurisdictions WHERE name <> ${otherSchool.name} ORDER BY type`;
      expect(parts).toEqual([
        { type: 'CITY', parts: 2 },
        { type: 'SCHOOL_DISTRICT_HIGH', parts: 1 },
      ]);
    });

    it('is stable: a second load matches both, and duplicates nothing', async () => {
      await seedTakenOverRow();
      await runRepairMigration();
      await loadInConfigOrder();

      const result = await loadInConfigOrder();

      expect(result.counts.failed).toBe(0);
      expect(await db.jurisdiction.count()).toBe(3);
    });

    it('never lets one type take over a row another type holds, even unrepaired', async () => {
      const school = await db.jurisdiction.create({
        data: {
          name: 'Fortuna Union High School District',
          type: 'SCHOOL_DISTRICT_HIGH',
          level: 'DISTRICT',
          stateCode: 'CA',
          fipsCode: '0614190',
        },
      });
      mockRegistry.getActive.mockReturnValue(
        buildPlugin({ ...sources, tigerLayers: [sources.tigerLayers![1]] }),
      );
      mockTigerFetcher.fetch.mockResolvedValueOnce([city]);

      const result = await service.loadAll({ force: true });

      expect(result.counts.failed).toBe(1);
      expect(
        await db.jurisdiction.findUnique({
          where: { id: school.id },
          select: { type: true, name: true },
        }),
      ).toEqual({
        type: 'SCHOOL_DISTRICT_HIGH',
        name: 'Fortuna Union High School District',
      });
    });
  });
});
