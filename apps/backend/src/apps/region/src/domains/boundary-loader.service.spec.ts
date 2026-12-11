import { Test, TestingModule } from '@nestjs/testing';
import { ShapesBuilderService } from './shapes/shapes-builder.service';
import { ShapesPublisherService } from './shapes/shapes-publisher.service';
import { BoundaryLoaderService, BoundaryRow } from './boundary-loader.service';
import {
  DbService,
  Jurisdiction,
  JurisdictionType,
  JurisdictionLevel,
} from '@opuspopuli/relationaldb-provider';
import {
  createMockDbService,
  type MockDbClient,
} from '@opuspopuli/relationaldb-provider/testing';
import {
  PluginRegistryService,
  type IRegionPlugin,
  type BoundarySourcesConfig,
} from '@opuspopuli/region-provider';
import { TigerFetcher } from './boundary-fetchers/tiger.fetcher';
import { GeoportalFetcher } from './boundary-fetchers/geoportal.fetcher';

interface MockPluginRegistry {
  getActive: jest.Mock;
}

function createMockRegistry(): MockPluginRegistry {
  return { getActive: jest.fn() };
}

function createMockPlugin(
  boundarySources?: BoundarySourcesConfig,
  regionInfoOverride?: Partial<{
    fipsCode: string | undefined;
    stateCode: string | undefined;
  }>,
): jest.Mocked<IRegionPlugin> {
  // Spread (not `??`) so callers can explicitly set fipsCode/stateCode to
  // undefined to exercise the missing-context skip path.
  const regionInfo = {
    id: 'california',
    name: 'California',
    description: 'CA',
    timezone: 'America/Los_Angeles',
    fipsCode: '06' as string | undefined,
    stateCode: 'CA' as string | undefined,
    ...regionInfoOverride,
  };
  return {
    getName: jest.fn().mockReturnValue('california'),
    getVersion: jest.fn().mockReturnValue('1.0.0-declarative'),
    getRegionInfo: jest.fn().mockReturnValue(regionInfo),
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

const SAMPLE_SOURCES: BoundarySourcesConfig = {
  ocdIdPrefix: 'ocd-division/country:us/state:ca',
  tigerLayers: [
    {
      layer: 'State_County/MapServer/1',
      outFields: 'GEOID,NAME',
      jurisdictionType: 'COUNTY',
      level: 'COUNTY',
      nameField: 'NAME',
      ocdIdSegment: '/county:${name}',
    },
  ],
};

const SAMPLE_ROW: BoundaryRow = {
  name: 'Alameda County',
  type: 'COUNTY' as JurisdictionType,
  level: 'COUNTY' as JurisdictionLevel,
  stateCode: 'CA',
  fipsCode: '06001',
  ocdId: 'ocd-division/country:us/state:ca/county:alameda_county',
  geometryGeoJSON: {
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
  },
};

describe('BoundaryLoaderService', () => {
  let service: BoundaryLoaderService;
  let mockDb: MockDbClient;
  let mockRegistry: MockPluginRegistry;
  let mockTigerFetcher: { fetch: jest.Mock; fetchDisplay: jest.Mock };
  let mockGeoportalFetcher: { fetch: jest.Mock };
  let mockShapes: { build: jest.Mock };
  let mockPublisher: { publish: jest.Mock };

  beforeEach(async () => {
    mockDb = createMockDbService();
    mockRegistry = createMockRegistry();
    // Fetcher behavior is exercised in their own specs. The loader's tests
    // verify orchestration: how it composes fetcher results into upserts.
    // No display sources by default (#1475): fetchDisplay → null.
    mockTigerFetcher = {
      fetch: jest.fn().mockResolvedValue([]),
      fetchDisplay: jest.fn().mockResolvedValue(null),
    };
    mockGeoportalFetcher = { fetch: jest.fn().mockResolvedValue([]) };
    mockShapes = {
      build: jest
        .fn()
        .mockResolvedValue({ frames: 0, shapes: 0, incompleteTypes: [] }),
    };
    mockPublisher = {
      publish: jest.fn().mockResolvedValue({
        skipped: 'up-to-date',
        files: 0,
        bytes: 0,
        pruned: 0,
      }),
    };
    // County boundary-source collection (#1136) reads enabled county rows on
    // every load; no counties is the default world for these tests.
    mockDb.regionPlugin.findMany.mockResolvedValue([] as never);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BoundaryLoaderService,
        { provide: DbService, useValue: mockDb },
        { provide: PluginRegistryService, useValue: mockRegistry },
        { provide: TigerFetcher, useValue: mockTigerFetcher },
        { provide: GeoportalFetcher, useValue: mockGeoportalFetcher },
        { provide: ShapesBuilderService, useValue: mockShapes },
        { provide: ShapesPublisherService, useValue: mockPublisher },
      ],
    }).compile();

    service = module.get<BoundaryLoaderService>(BoundaryLoaderService);
  });

  describe('loadAll() skip paths', () => {
    it('returns no-active-plugin when the registry has no plugin', async () => {
      mockDb.$queryRaw.mockResolvedValue([{ count: 0 }]);
      mockRegistry.getActive.mockReturnValue(undefined);

      const result = await service.loadAll();

      expect(result.skipped).toBe('no-active-plugin');
      expect(result.counts.existing).toBe(0);
      expect(mockDb.jurisdiction.upsert).not.toHaveBeenCalled();
    });

    it('returns no-boundary-sources when the plugin returns undefined', async () => {
      mockDb.$queryRaw.mockResolvedValue([{ count: 0 }]);
      mockRegistry.getActive.mockReturnValue(createMockPlugin(undefined));

      const result = await service.loadAll();

      expect(result.skipped).toBe('no-boundary-sources');
      expect(mockDb.jurisdiction.upsert).not.toHaveBeenCalled();
    });

    it('returns already-populated when boundaries are already loaded and force is not set', async () => {
      // The gate counts jurisdictions WITH a boundary, not jurisdictions that
      // exist (#1107). Identity-only rows must not suppress the load.
      mockDb.$queryRaw.mockResolvedValue([{ count: 7000 }]);
      mockRegistry.getActive.mockReturnValue(createMockPlugin(SAMPLE_SOURCES));

      const result = await service.loadAll();

      expect(result.skipped).toBe('already-populated');
      expect(result.counts.existing).toBe(7000);
      expect(mockDb.jurisdiction.upsert).not.toHaveBeenCalled();
    });

    it('does NOT skip when jurisdictions exist but have no boundaries', async () => {
      // The bug this gate had: region plugin seeding creates jurisdiction
      // identity without geometry, so `jurisdiction.count()` was non-zero from
      // the first boot and the loader skipped forever. Production sat at 231
      // jurisdictions and 0 boundaries, logging "already loaded" each time,
      // while jurisdiction-resolution ran containment queries against an empty
      // column and county representatives could never resolve.
      mockDb.jurisdiction.count.mockResolvedValue(231);
      mockDb.$queryRaw.mockResolvedValue([{ count: 0 }]);
      mockRegistry.getActive.mockReturnValue(createMockPlugin(SAMPLE_SOURCES));

      const result = await service.loadAll();

      expect(result.skipped).toBeUndefined();
    });

    it('does NOT return already-populated when force=true', async () => {
      mockDb.$queryRaw.mockResolvedValue([{ count: 7000 }]);
      mockRegistry.getActive.mockReturnValue(createMockPlugin(SAMPLE_SOURCES));

      const result = await service.loadAll({ force: true });

      // With mocked fetchers returning [], the load completes a no-op happy
      // path: existing=7000, upserted=0. The assertion that matters:
      // skipped is NOT set on force=true.
      expect(result.skipped).toBeUndefined();
      expect(result.counts.existing).toBe(7000);
    });

    it('returns no-boundary-sources when the plugin declared sources but the regionInfo is missing fipsCode/stateCode', async () => {
      mockDb.$queryRaw.mockResolvedValue([{ count: 0 }]);
      // Federal-like plugin: boundarySources present but no fipsCode set.
      mockRegistry.getActive.mockReturnValue(
        createMockPlugin(SAMPLE_SOURCES, {
          fipsCode: undefined as unknown as string,
        }),
      );

      const result = await service.loadAll();

      expect(result.skipped).toBe('no-boundary-sources');
      expect(mockTigerFetcher.fetch).not.toHaveBeenCalled();
      expect(mockGeoportalFetcher.fetch).not.toHaveBeenCalled();
    });
  });

  describe('fetcher dispatch', () => {
    it('calls TigerFetcher.fetch once per tigerLayer, GeoportalFetcher.fetch once per geoportalLayer', async () => {
      mockDb.$queryRaw.mockResolvedValue([{ count: 0 }]);
      const sources: BoundarySourcesConfig = {
        ocdIdPrefix: 'ocd-division/country:us/state:ca',
        tigerLayers: [
          {
            layer: 'State_County/MapServer/1',
            outFields: 'GEOID,NAME',
            jurisdictionType: 'COUNTY',
            level: 'COUNTY',
            nameField: 'NAME',
          },
          {
            layer: 'Legislative/MapServer/1',
            outFields: 'GEOID,SLDUST',
            jurisdictionType: 'STATE_SENATE_DISTRICT',
            level: 'STATE',
            nameField: 'SLDUST',
          },
        ],
        geoportalLayers: [
          {
            url: 'https://example.gov/fire/FeatureServer/0',
            outFields: 'OBJECTID,AGENCY',
            jurisdictionType: 'FIRE_DISTRICT',
            level: 'DISTRICT',
            nameField: 'AGENCY',
          },
        ],
      };
      mockRegistry.getActive.mockReturnValue(createMockPlugin(sources));

      await service.loadAll();

      expect(mockTigerFetcher.fetch).toHaveBeenCalledTimes(2);
      expect(mockGeoportalFetcher.fetch).toHaveBeenCalledTimes(1);
      // Verify the ocdIdPrefix is threaded through to each fetcher call.
      expect(mockTigerFetcher.fetch).toHaveBeenCalledWith(
        expect.any(Object),
        { fipsCode: '06', stateCode: 'CA' },
        'ocd-division/country:us/state:ca',
      );
      expect(mockGeoportalFetcher.fetch).toHaveBeenCalledWith(
        expect.any(Object),
        { fipsCode: '06', stateCode: 'CA' },
        'ocd-division/country:us/state:ca',
      );
    });

    it('aggregates rows from both fetchers and upserts the union', async () => {
      mockDb.$queryRaw.mockResolvedValue([{ count: 0 }]);
      const sources: BoundarySourcesConfig = {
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
            url: 'https://example.gov/fire/FeatureServer/0',
            outFields: 'OBJECTID,AGENCY',
            jurisdictionType: 'FIRE_DISTRICT',
            level: 'DISTRICT',
            nameField: 'AGENCY',
          },
        ],
      };
      mockRegistry.getActive.mockReturnValue(createMockPlugin(sources));
      mockTigerFetcher.fetch.mockResolvedValueOnce([SAMPLE_ROW]);
      mockGeoportalFetcher.fetch.mockResolvedValueOnce([
        { ...SAMPLE_ROW, fipsCode: 'ca-fire-42', name: 'Berkeley FD' },
      ]);
      mockDb.jurisdiction.findUnique.mockResolvedValue({
        id: 'jur-x',
        type: 'COUNTY',
      } as Jurisdiction);

      const result = await service.loadAll();

      expect(result.counts.upserted).toBe(2);
    });
  });

  describe('upsertBoundary()', () => {
    // Exercise the upsert path directly via a runtime spy on fetchAll. The
    // fetchers come online in subtask 5; until then loadAll() always gets
    // an empty list. Patching the private fetchAll() lets us verify the
    // persistence layer in isolation.

    function patchFetchAll(rows: BoundaryRow[]): void {
      jest
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .spyOn(service as any, 'fetchAll')
        .mockResolvedValue([rows]);
    }

    it('updates the jurisdiction matched by fipsCode, then writes the boundary via $executeRaw', async () => {
      mockDb.$queryRaw.mockResolvedValue([{ count: 0 }]);
      mockRegistry.getActive.mockReturnValue(createMockPlugin(SAMPLE_SOURCES));
      patchFetchAll([SAMPLE_ROW]);
      mockDb.jurisdiction.findUnique.mockResolvedValueOnce({
        id: 'jur-1',
        type: 'COUNTY',
      } as Jurisdiction);

      const result = await service.loadAll();

      expect(result.counts.upserted).toBe(1);
      expect(result.counts.failed).toBe(0);
      expect(mockDb.jurisdiction.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { fipsCode: '06001' } }),
      );
      expect(mockDb.jurisdiction.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'jur-1' },
          data: expect.objectContaining({
            name: 'Alameda County',
            type: 'COUNTY',
          }),
        }),
      );
      expect(mockDb.jurisdiction.create).not.toHaveBeenCalled();
      expect(mockDb.$executeRaw).toHaveBeenCalled();
    });

    // #1118. Districts were seeded with one FIPS convention ('06SD001') and
    // the fetcher builds another ('sldu-06001'), while both agree on the
    // OCD-ID. Keying on FIPS alone sent these rows down the create path,
    // where they died on the ocd_id unique constraint — 173 jurisdictions
    // silently kept no geometry, so address-to-district resolution had
    // nothing to match. Matching on the second key is what fixes it.
    it('updates the jurisdiction matched by ocdId when the fipsCode lookup misses', async () => {
      mockDb.$queryRaw.mockResolvedValue([{ count: 0 }]);
      mockRegistry.getActive.mockReturnValue(createMockPlugin(SAMPLE_SOURCES));
      patchFetchAll([
        {
          ...SAMPLE_ROW,
          fipsCode: 'sldu-06001',
          ocdId: 'ocd-division/country:us/state:ca/sldu:1',
        },
      ]);
      mockDb.jurisdiction.findUnique
        // FIPS lookup misses — the seeded row carries '06SD001'.
        .mockResolvedValueOnce(null)
        // OCD-ID lookup finds that same seeded row.
        .mockResolvedValueOnce({
          id: 'jur-seeded',
          type: 'COUNTY',
        } as Jurisdiction);

      const result = await service.loadAll();

      expect(result.counts.upserted).toBe(1);
      expect(result.counts.failed).toBe(0);
      // The row is updated, NOT created — a create is what raised
      // "Unique constraint failed on the fields: (ocd_id)".
      expect(mockDb.jurisdiction.create).not.toHaveBeenCalled();
      expect(mockDb.jurisdiction.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'jur-seeded' } }),
      );
      // And the geometry actually lands.
      expect(mockDb.$executeRaw).toHaveBeenCalled();
    });

    it("reconciles the source's fipsCode onto the row matched by ocdId", async () => {
      mockDb.$queryRaw.mockResolvedValue([{ count: 0 }]);
      mockRegistry.getActive.mockReturnValue(createMockPlugin(SAMPLE_SOURCES));
      patchFetchAll([{ ...SAMPLE_ROW, fipsCode: 'sldu-06001' }]);
      mockDb.jurisdiction.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          id: 'jur-seeded',
          type: 'COUNTY',
        } as Jurisdiction);

      await service.loadAll();

      // Without this the next load repeats the miss forever.
      expect(mockDb.jurisdiction.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ fipsCode: 'sldu-06001' }),
        }),
      );
    });

    it('refuses a code held by another type rather than overwrite it (#1526)', async () => {
      mockDb.$queryRaw.mockResolvedValue([{ count: 0 }]);
      mockRegistry.getActive.mockReturnValue(createMockPlugin(SAMPLE_SOURCES));
      patchFetchAll([
        {
          ...SAMPLE_ROW,
          type: 'CITY' as JurisdictionType,
          name: 'Cloverdale city',
        },
      ]);
      mockDb.jurisdiction.findUnique.mockResolvedValueOnce({
        id: 'jur-school',
        type: 'SCHOOL_DISTRICT_HIGH',
        name: 'Fortuna Union High School District',
      } as Jurisdiction);

      const result = await service.loadAll();

      expect(result.counts.failed).toBe(1);
      expect(result.counts.upserted).toBe(0);
      expect(mockDb.jurisdiction.update).not.toHaveBeenCalled();
    });

    it('adopts its own row under the code it had before its layer was prefixed (#1526)', async () => {
      mockDb.$queryRaw.mockResolvedValue([{ count: 0 }]);
      mockRegistry.getActive.mockReturnValue(createMockPlugin(SAMPLE_SOURCES));
      patchFetchAll([
        {
          ...SAMPLE_ROW,
          type: 'SCHOOL_DISTRICT_HIGH' as JurisdictionType,
          fipsCode: 'scsd-0614190',
          unprefixedFipsCode: '0614190',
          ocdId: undefined,
        },
      ]);
      mockDb.jurisdiction.findUnique.mockResolvedValue(null);
      mockDb.jurisdiction.findFirst.mockResolvedValueOnce({
        id: 'jur-old',
      } as Jurisdiction);

      const result = await service.loadAll();

      expect(mockDb.jurisdiction.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            fipsCode: '0614190',
            type: 'SCHOOL_DISTRICT_HIGH',
            vintage: '',
          },
        }),
      );
      expect(mockDb.jurisdiction.create).not.toHaveBeenCalled();
      expect(mockDb.jurisdiction.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'jur-old' },
          data: expect.objectContaining({ fipsCode: 'scsd-0614190' }),
        }),
      );
      expect(result.counts.upserted).toBe(1);
    });

    it('leaves fipsCode alone when the row carries only an ocdId', async () => {
      mockDb.$queryRaw.mockResolvedValue([{ count: 0 }]);
      mockRegistry.getActive.mockReturnValue(createMockPlugin(SAMPLE_SOURCES));
      patchFetchAll([{ ...SAMPLE_ROW, fipsCode: undefined }]);
      mockDb.jurisdiction.findUnique.mockResolvedValueOnce({
        id: 'jur-2',
        type: 'COUNTY',
      } as Jurisdiction);

      const result = await service.loadAll();

      expect(result.counts.upserted).toBe(1);
      // Only the OCD-ID lookup runs — there is no FIPS to look up.
      expect(mockDb.jurisdiction.findUnique).toHaveBeenCalledTimes(1);
      expect(mockDb.jurisdiction.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { ocdId_vintage: { ocdId: SAMPLE_ROW.ocdId, vintage: '' } },
        }),
      );
      expect(mockDb.jurisdiction.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.not.objectContaining({ fipsCode: expect.anything() }),
        }),
      );
    });

    it('creates the jurisdiction when neither key matches anything', async () => {
      mockDb.$queryRaw.mockResolvedValue([{ count: 0 }]);
      mockRegistry.getActive.mockReturnValue(createMockPlugin(SAMPLE_SOURCES));
      patchFetchAll([SAMPLE_ROW]);
      mockDb.jurisdiction.findUnique.mockResolvedValue(null);
      mockDb.jurisdiction.create.mockResolvedValue({
        id: 'jur-new',
        type: 'COUNTY',
      } as Jurisdiction);

      const result = await service.loadAll();

      expect(result.counts.upserted).toBe(1);
      expect(mockDb.jurisdiction.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            fipsCode: '06001',
            ocdId: SAMPLE_ROW.ocdId,
          }),
        }),
      );
      expect(mockDb.$executeRaw).toHaveBeenCalled();
    });

    it('adopts the row a concurrent worker created when the create loses the race', async () => {
      mockDb.$queryRaw.mockResolvedValue([{ count: 0 }]);
      mockRegistry.getActive.mockReturnValue(createMockPlugin(SAMPLE_SOURCES));
      patchFetchAll([SAMPLE_ROW]);
      mockDb.jurisdiction.findUnique
        // Both lookups miss...
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        // ...but by the time we insert, a parallel row got there first.
        .mockResolvedValueOnce({
          id: 'jur-raced',
          type: 'COUNTY',
        } as Jurisdiction);
      mockDb.jurisdiction.create.mockRejectedValue(
        new Error('Unique constraint failed on the fields: (`ocd_id`)'),
      );

      const result = await service.loadAll();

      // Adopted, not counted as a failure, and the geometry still lands.
      expect(result.counts.upserted).toBe(1);
      expect(result.counts.failed).toBe(0);
      expect(mockDb.jurisdiction.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'jur-raced' } }),
      );
      expect(mockDb.$executeRaw).toHaveBeenCalled();
    });

    it('still reports a failure when the create fails and no row exists', async () => {
      mockDb.$queryRaw.mockResolvedValue([{ count: 0 }]);
      mockRegistry.getActive.mockReturnValue(createMockPlugin(SAMPLE_SOURCES));
      patchFetchAll([SAMPLE_ROW]);
      mockDb.jurisdiction.findUnique.mockResolvedValue(null);
      mockDb.jurisdiction.create.mockRejectedValue(new Error('db down'));

      const result = await service.loadAll();

      // The adopt path must not swallow a genuine write failure.
      expect(result.counts.upserted).toBe(0);
      expect(result.counts.failed).toBe(1);
    });

    it('counts rows missing both fipsCode AND ocdId without throwing', async () => {
      mockDb.$queryRaw.mockResolvedValue([{ count: 0 }]);
      mockRegistry.getActive.mockReturnValue(createMockPlugin(SAMPLE_SOURCES));
      patchFetchAll([{ ...SAMPLE_ROW, fipsCode: undefined, ocdId: undefined }]);

      const result = await service.loadAll();

      expect(result.counts.missingKey).toBe(1);
      expect(result.counts.upserted).toBe(0);
      expect(result.counts.failed).toBe(0);
      expect(mockDb.jurisdiction.findUnique).not.toHaveBeenCalled();
      expect(mockDb.jurisdiction.create).not.toHaveBeenCalled();
    });

    it("catches per-row failures so one bad row doesn't abort the rest", async () => {
      mockDb.$queryRaw.mockResolvedValue([{ count: 0 }]);
      mockRegistry.getActive.mockReturnValue(createMockPlugin(SAMPLE_SOURCES));
      patchFetchAll([
        SAMPLE_ROW,
        { ...SAMPLE_ROW, fipsCode: '06013', name: 'Contra Costa County' },
      ]);
      mockDb.jurisdiction.findUnique
        .mockRejectedValueOnce(new Error('boom: prisma race'))
        .mockResolvedValueOnce({ id: 'jur-3', type: 'COUNTY' } as Jurisdiction);

      const result = await service.loadAll();

      expect(result.counts.upserted).toBe(1);
      expect(result.counts.failed).toBe(1);
    });
  });

  describe('county boundary sources (#1136)', () => {
    const SONOMA_SOURCES = {
      ocdIdPrefix: 'ocd-division/country:us/state:ca/county:sonoma',
      geoportalLayers: [
        {
          url: 'https://socogis.example/FeatureServer/0',
          outFields: 'SupNum',
          jurisdictionType: 'COUNTY_SUPERVISOR_DISTRICT',
          level: 'COUNTY',
          nameField: 'SupDstr',
        },
      ],
    };

    it("fetches an enabled county plugin's layers with the COUNTY fips context", async () => {
      // The state plugin must proceed past preconditions for county sources
      // to be collected at all — the gate is deliberate (a region without
      // state-level sources declaring county ones is hypothetical today).
      mockDb.$queryRaw.mockResolvedValue([{ count: 0 }]);
      mockRegistry.getActive.mockReturnValue(
        createMockPlugin({ ocdIdPrefix: 'ocd-division/country:us/state:ca' }),
      );
      mockDb.regionPlugin.findMany.mockResolvedValue([
        {
          name: 'california-sonoma',
          config: {
            fipsCode: '06097',
            stateCode: 'CA',
            boundarySources: SONOMA_SOURCES,
          },
        },
      ] as never);

      await service.loadAll({ force: true });

      const countyCall = mockGeoportalFetcher.fetch.mock.calls.find(
        ([, ctx]) => ctx.fipsCode === '06097',
      );
      expect(countyCall).toBeDefined();
      // The county's own OCD prefix, not the state's — supervisorial OCD-IDs
      // are scoped per county.
      expect(countyCall![2]).toBe(SONOMA_SOURCES.ocdIdPrefix);
    });

    it('skips a county that declares sources but lacks fips/state, loudly', async () => {
      mockDb.$queryRaw.mockResolvedValue([{ count: 0 }]);
      mockRegistry.getActive.mockReturnValue(
        createMockPlugin({ ocdIdPrefix: 'ocd-division/country:us/state:ca' }),
      );
      mockDb.regionPlugin.findMany.mockResolvedValue([
        {
          name: 'california-broken',
          config: { boundarySources: SONOMA_SOURCES },
        },
      ] as never);

      await service.loadAll({ force: true });

      const countyCalls = mockGeoportalFetcher.fetch.mock.calls.filter(
        ([, ctx]) => ctx.fipsCode !== '06',
      );
      expect(countyCalls).toHaveLength(0);
    });

    it('counties without boundarySources cost nothing — 57 of 58 today', async () => {
      mockDb.$queryRaw.mockResolvedValue([{ count: 0 }]);
      mockRegistry.getActive.mockReturnValue(
        createMockPlugin({ ocdIdPrefix: 'ocd-division/country:us/state:ca' }),
      );
      mockDb.regionPlugin.findMany.mockResolvedValue([
        {
          name: 'california-alpine',
          config: { fipsCode: '06003', stateCode: 'CA' },
        },
      ] as never);

      await service.loadAll({ force: true });

      const countyCalls = mockGeoportalFetcher.fetch.mock.calls.filter(
        ([, ctx]) => ctx.fipsCode === '06003',
      );
      expect(countyCalls).toHaveLength(0);
    });

    // #1122 durability: the state group is upserted before any county group
    // runs, and a failing county no longer sinks the whole refresh. This is
    // the property that fixes the production symptom — congressional (state
    // group) persisted while the Sonoma supervisorial (county group) did not.
    it('persists the state group even when a county fetch fails, and does not throw', async () => {
      mockDb.$queryRaw.mockResolvedValue([{ count: 0 }]);
      mockRegistry.getActive.mockReturnValue(createMockPlugin(SAMPLE_SOURCES));
      mockDb.regionPlugin.findMany.mockResolvedValue([
        {
          name: 'california-sonoma',
          config: {
            fipsCode: '06097',
            stateCode: 'CA',
            boundarySources: SONOMA_SOURCES,
          },
        },
      ] as never);

      // First fetchAll (state group) yields a row; second (county group) throws.
      jest
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .spyOn(service as any, 'fetchAll')
        .mockResolvedValueOnce([[SAMPLE_ROW]])
        .mockRejectedValueOnce(new Error('socogis 503'));
      mockDb.jurisdiction.findUnique.mockResolvedValueOnce({
        id: 'jur-1',
        type: 'COUNTY',
      } as never);

      const result = await service.loadAll({ force: true });

      // Did not throw; state row committed before the county failure.
      expect(result.counts.upserted).toBe(1);
      expect(mockDb.jurisdiction.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'jur-1' } }),
      );
    });
  });

  describe('display geometry (#1475)', () => {
    const DISPLAY = {
      url: 'https://maps.example.gov/arcgis/rest/services/Generalized/State_County/MapServer',
      layerName: 'Counties 500K',
    };
    const DISPLAY_SOURCES: BoundarySourcesConfig = {
      ocdIdPrefix: 'ocd-division/country:zz',
      displayProjection: 3310,
      tigerLayers: [{ ...SAMPLE_SOURCES.tigerLayers![0], display: DISPLAY }],
    };
    const displayRow = (fipsCode: string) => ({
      fipsCode,
      geometryGeoJSON: SAMPLE_ROW.geometryGeoJSON,
    });
    /** The SQL text of a tagged-template call. */
    const sqlOf = (call: unknown[]) => (call[0] as string[]).join('?');
    /** Boundaries loaded (the boundary step skips), then the layer's staleness. */
    const boundariesLoadedAndLayer = (stale: boolean) =>
      mockDb.$queryRaw
        .mockResolvedValueOnce([{ count: 7000 }])
        .mockResolvedValueOnce([{ stale }]);

    beforeEach(() => {
      mockRegistry.getActive.mockReturnValue(createMockPlugin(DISPLAY_SOURCES));
    });

    it('fetches a stale layer even when the boundary step skips', async () => {
      boundariesLoadedAndLayer(true);
      mockTigerFetcher.fetchDisplay.mockResolvedValueOnce({
        rows: [displayRow('99001'), displayRow('99003')],
        complete: false,
      });
      mockDb.$executeRaw.mockResolvedValueOnce(2 as never);

      const result = await service.loadAll();

      expect(result.skipped).toBe('already-populated');
      expect(mockTigerFetcher.fetch).not.toHaveBeenCalled();
      expect(result.display).toEqual({
        updated: 2,
        unmatched: 0,
        uncovered: 0,
        current: 0,
        failedLayers: 0,
        ambiguousLayers: 0,
      });
    });

    it('asks whether the layer is missing rows or came from another source', async () => {
      boundariesLoadedAndLayer(false);

      await service.loadAll();

      const call = mockDb.$queryRaw.mock.calls[1];
      expect(sqlOf(call)).toMatch(/display_source IS DISTINCT FROM/);
      // type, then the layer's fips prefix (twice: length and value), then the source key.
      expect(call.slice(1)).toEqual([
        'COUNTY',
        '',
        '',
        `${DISPLAY.url}#${DISPLAY.layerName}`,
      ]);
    });

    it('leaves a current layer alone, unless forced', async () => {
      boundariesLoadedAndLayer(false);

      const result = await service.loadAll();

      expect(mockTigerFetcher.fetchDisplay).not.toHaveBeenCalled();
      expect(result.display).toEqual({
        updated: 0,
        unmatched: 0,
        uncovered: 0,
        current: 1,
        failedLayers: 0,
        ambiguousLayers: 0,
      });

      mockDb.$queryRaw.mockResolvedValue([{ count: 7000 }]);
      mockTigerFetcher.fetchDisplay.mockResolvedValueOnce({
        rows: [displayRow('99001')],
        complete: false,
      });
      mockDb.$executeRaw.mockResolvedValue(1 as never);
      const forced = await service.loadAll({ force: true });
      expect(forced.display?.updated).toBe(1);
    });

    it('writes display_boundary and its source — never the boundary districts are resolved from', async () => {
      boundariesLoadedAndLayer(true);
      mockTigerFetcher.fetchDisplay.mockResolvedValueOnce({
        rows: [displayRow('99001')],
        complete: false,
      });
      mockDb.$executeRaw.mockResolvedValueOnce(1 as never);

      await service.loadAll();

      const call = mockDb.$executeRaw.mock.calls[0];
      const sql = sqlOf(call);
      expect(sql).toContain('SET display_boundary');
      expect(sql).toContain('display_source =');
      expect(sql).not.toMatch(/SET boundary/);
      expect(sql).toContain('ST_MakeValid');
      // Parameters bind in SQL order: the source key, then the payload.
      expect(call[1]).toBe(`${DISPLAY.url}#${DISPLAY.layerName}`);
      expect(JSON.parse(call[2] as string)).toEqual([
        { fips: '99001', geom: SAMPLE_ROW.geometryGeoJSON },
      ]);
    });

    it('records rows a complete fetch did not contain as checked, not covered', async () => {
      boundariesLoadedAndLayer(true);
      mockTigerFetcher.fetchDisplay.mockResolvedValueOnce({
        rows: [displayRow('99001')],
        complete: true,
      });
      mockDb.$executeRaw
        .mockResolvedValueOnce(1 as never)
        .mockResolvedValueOnce(1 as never);

      const result = await service.loadAll();

      const mark = mockDb.$executeRaw.mock.calls[1];
      expect(sqlOf(mark)).toMatch(
        /SET display_boundary = NULL, display_source =/,
      );
      expect(sqlOf(mark)).toMatch(/fips_code <> ALL/);
      // Only the rows this layer owns: its type and its fips prefix.
      expect(sqlOf(mark)).toMatch(/left\(fips_code, length\(\?\)\) = \?/);
      expect(mark.slice(1)).toEqual([
        `${DISPLAY.url}#${DISPLAY.layerName}`,
        'COUNTY',
        '',
        '',
        ['99001'],
      ]);
      expect(result.display?.uncovered).toBe(1);
    });

    it("scopes a layer's staleness and coverage to its own fips prefix", async () => {
      mockRegistry.getActive.mockReturnValue(
        createMockPlugin({
          ...DISPLAY_SOURCES,
          tigerLayers: [
            { ...DISPLAY_SOURCES.tigerLayers![0], fipsPrefix: 'east-' },
          ],
        }),
      );
      boundariesLoadedAndLayer(true);
      mockTigerFetcher.fetchDisplay.mockResolvedValueOnce({
        rows: [displayRow('east-1')],
        complete: true,
      });
      mockDb.$executeRaw.mockResolvedValue(1 as never);

      await service.loadAll();

      expect(mockDb.$queryRaw.mock.calls[1].slice(1)).toEqual([
        'COUNTY',
        'east-',
        'east-',
        `${DISPLAY.url}#${DISPLAY.layerName}`,
      ]);
      expect(mockDb.$executeRaw.mock.calls[1].slice(3, 5)).toEqual([
        'east-',
        'east-',
      ]);
    });

    it('leaves out two layers of one type whose prefixes overlap, and fetches the rest', async () => {
      const county = DISPLAY_SOURCES.tigerLayers![0];
      mockRegistry.getActive.mockReturnValue(
        createMockPlugin({
          ...DISPLAY_SOURCES,
          tigerLayers: [
            county,
            { ...county, fipsPrefix: 'east-' },
            {
              ...county,
              jurisdictionType: 'STATE_SENATE_DISTRICT',
              fipsPrefix: 'sldu-',
            },
          ],
        }),
      );
      mockDb.$queryRaw
        .mockResolvedValueOnce([{ count: 7000 }])
        .mockResolvedValueOnce([{ stale: false }]);

      const result = await service.loadAll();

      expect(result.display?.ambiguousLayers).toBe(2);
      expect(result.display?.current).toBe(1);
      expect(mockTigerFetcher.fetchDisplay).not.toHaveBeenCalled();
    });

    it('infers nothing about coverage from an incomplete fetch', async () => {
      boundariesLoadedAndLayer(true);
      mockTigerFetcher.fetchDisplay.mockResolvedValueOnce({
        rows: [displayRow('99001')],
        complete: false,
      });
      mockDb.$executeRaw.mockResolvedValueOnce(1 as never);

      const result = await service.loadAll();

      expect(mockDb.$executeRaw).toHaveBeenCalledTimes(1);
      expect(result.display?.uncovered).toBe(0);
    });

    it('counts display features that matched no jurisdiction', async () => {
      boundariesLoadedAndLayer(true);
      mockTigerFetcher.fetchDisplay.mockResolvedValueOnce({
        rows: [displayRow('99001'), displayRow('99002'), displayRow('99003')],
        complete: false,
      });
      mockDb.$executeRaw.mockResolvedValueOnce(2 as never);

      const result = await service.loadAll();

      expect(result.display?.unmatched).toBe(1);
    });

    it('writes nothing for a layer whose display fetch came back empty', async () => {
      boundariesLoadedAndLayer(true);
      mockTigerFetcher.fetchDisplay.mockResolvedValueOnce({
        rows: [],
        complete: false,
      });

      const result = await service.loadAll();

      expect(mockDb.$executeRaw).not.toHaveBeenCalled();
      expect(result.display?.updated).toBe(0);
    });

    it('carries on past a layer that throws, and still builds shapes', async () => {
      mockRegistry.getActive.mockReturnValue(
        createMockPlugin({
          ...DISPLAY_SOURCES,
          tigerLayers: [
            DISPLAY_SOURCES.tigerLayers![0],
            {
              ...DISPLAY_SOURCES.tigerLayers![0],
              jurisdictionType: 'STATE_SENATE_DISTRICT',
            },
          ],
        }),
      );
      mockDb.$queryRaw
        .mockResolvedValueOnce([{ count: 7000 }])
        .mockResolvedValueOnce([{ stale: true }])
        .mockResolvedValueOnce([{ stale: true }]);
      mockTigerFetcher.fetchDisplay
        .mockResolvedValueOnce({ rows: [displayRow('99001')], complete: false })
        .mockResolvedValueOnce({
          rows: [displayRow('99101')],
          complete: false,
        });
      mockDb.$executeRaw
        .mockRejectedValueOnce(
          new Error('ST_GeomFromGeoJSON: bad input') as never,
        )
        .mockResolvedValueOnce(1 as never);

      const result = await service.loadAll();

      expect(result.display).toEqual({
        updated: 1,
        unmatched: 0,
        uncovered: 0,
        current: 0,
        failedLayers: 1,
        ambiguousLayers: 0,
      });
      expect(mockShapes.build).toHaveBeenCalled();
    });

    it('does nothing without an active region', async () => {
      mockRegistry.getActive.mockReturnValue(undefined);
      mockDb.$queryRaw.mockResolvedValue([{ count: 0 }]);

      const result = await service.loadAll();

      expect(result.skipped).toBe('no-active-plugin');
      expect(result.display).toBeUndefined();
      expect(mockTigerFetcher.fetchDisplay).not.toHaveBeenCalled();
    });
  });

  describe('map shapes (#1475)', () => {
    beforeEach(() => {
      mockRegistry.getActive.mockReturnValue(createMockPlugin(SAMPLE_SOURCES));
    });

    it('forces a rebuild when the boundary step wrote rows', async () => {
      mockDb.$queryRaw.mockResolvedValue([{ count: 0 }]);
      mockTigerFetcher.fetch.mockResolvedValueOnce([SAMPLE_ROW]);
      mockDb.jurisdiction.findUnique.mockResolvedValue({
        id: 'jur-1',
        type: 'COUNTY',
      } as Jurisdiction);

      await service.loadAll();

      expect(mockShapes.build).toHaveBeenCalledWith(SAMPLE_SOURCES, [], {
        force: true,
      });
    });

    it('asks without force when nothing changed, so the fingerprint decides', async () => {
      mockDb.$queryRaw.mockResolvedValue([{ count: 7000 }]);

      const result = await service.loadAll();

      expect(mockShapes.build).toHaveBeenCalledWith(SAMPLE_SOURCES, [], {
        force: false,
      });
      expect(result.shapes).toEqual({
        frames: 0,
        shapes: 0,
        incompleteTypes: [],
      });
    });

    it('reports a failed build in the result instead of throwing', async () => {
      mockDb.$queryRaw.mockResolvedValue([{ count: 7000 }]);
      mockShapes.build.mockRejectedValueOnce(
        new Error('Cannot fit an empty bbox'),
      );

      const result = await service.loadAll();

      expect(result.ok).toBe(true);
      expect(result.shapes?.error).toBe('Cannot fit an empty bbox');
    });

    it('publishes the shapes after building them (#1498)', async () => {
      mockDb.$queryRaw.mockResolvedValue([{ count: 7000 }]);

      const result = await service.loadAll();

      expect(mockPublisher.publish).toHaveBeenCalledTimes(1);
      expect(result.publish?.skipped).toBe('up-to-date');
    });

    it.each([
      [
        'a failed build',
        { frames: 0, shapes: 0, incompleteTypes: [], error: 'x' },
      ],
      [
        'a build another service holds',
        { frames: 0, shapes: 0, incompleteTypes: [], skipped: 'busy' },
      ],
    ])('does not publish after %s', async (_label, built) => {
      mockDb.$queryRaw.mockResolvedValue([{ count: 7000 }]);
      mockShapes.build.mockResolvedValueOnce(built);

      const result = await service.loadAll();

      expect(mockPublisher.publish).not.toHaveBeenCalled();
      expect(result.publish).toBeUndefined();
    });

    it('reports a failed publish in the result instead of throwing', async () => {
      mockDb.$queryRaw.mockResolvedValue([{ count: 7000 }]);
      mockPublisher.publish.mockRejectedValueOnce(new Error('bucket gone'));

      const result = await service.loadAll();

      expect(result.ok).toBe(true);
      expect(result.publish?.error).toBe('bucket gone');
    });

    it('reads the region plugins once per load', async () => {
      mockDb.$queryRaw.mockResolvedValue([{ count: 7000 }]);

      await service.loadAll();

      expect(mockDb.regionPlugin.findMany).toHaveBeenCalledTimes(1);
      expect(mockRegistry.getActive).toHaveBeenCalledTimes(1);
    });
  });
});
