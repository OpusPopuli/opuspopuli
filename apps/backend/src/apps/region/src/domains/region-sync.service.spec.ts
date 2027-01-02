import { Logger } from '@nestjs/common';
import {
  emptyCampaignFinanceResult,
  METRICS_OBSERVER,
  PromptTooLargeError,
} from '@opuspopuli/common';
import { Test, TestingModule } from '@nestjs/testing';

import {
  RegionSyncService,
  billPruneLimit,
  electionScopeOf,
  isSessionCovered,
  statisticsScopeOf,
  normalizeCommitteeName,
  type EnrichmentOutcome,
} from './region-sync.service';
import { SyncPhaseTracker } from './sync-phase-logger';
import { PropositionsSyncService } from './propositions-sync.service';
import { MeetingsSyncService } from './meetings-sync.service';
import { RepresentativesSyncService } from './representatives-sync.service';
import { CampaignFinanceSyncService } from './campaign-finance-sync.service';
import { CivicsSyncService } from './civics-sync.service';
import * as resilientFetch from './resilient-fetch';
import { RegionPluginService } from './region-plugin.service';
import { RegionCacheService } from './region-cache.service';
import { HOST_RATE_LIMITER, REGION_CACHE } from './region.tokens';
import { PropositionAnalysisService } from './proposition-analysis.service';
import { PropositionFinanceLinkerService } from './proposition-finance-linker.service';
import { DbService } from '@opuspopuli/relationaldb-provider';
import { computeActiveCaSessionYears } from './bill-lifecycle';
import {
  createMockDbService,
  type MockDbClient,
} from '@opuspopuli/relationaldb-provider/testing';
import {
  DataType,
  SyncDepth,
  PropositionStatus,
  Proposition,
  PluginLoaderService,
  PluginRegistryService,
  reportSourceFailure,
  type IRegionPlugin,
  type RegisteredPlugin,
  type SyncResult,
} from '@opuspopuli/region-provider';

/** Minimal mock for PluginRegistryService used across test suites. */
interface MockPluginRegistry {
  register: jest.Mock;
  unregister: jest.Mock;
  getActive: jest.Mock;
  registerLocal: jest.Mock;
  replaceLocal: jest.Mock;
  registerFederal: jest.Mock;
  getLocal: jest.Mock;
  getFederal: jest.Mock;
  getAll: jest.Mock;
  getStatePlugins: jest.Mock;
  getActiveName: jest.Mock;
  hasActive: jest.Mock;
  getHealth: jest.Mock;
  getStatus: jest.Mock;
  onModuleDestroy: jest.Mock;
}

/** Minimal mock for PluginLoaderService used across test suites. */
interface MockPluginLoader {
  loadPlugin: jest.Mock;
  buildPlugin: jest.Mock;
  loadFederalPlugin: jest.Mock;
  unloadPlugin: jest.Mock;
}

const mockRegionInfo = {
  id: 'test-region',
  name: 'Test Region',
  description: 'A test region for testing',
  timezone: 'America/Los_Angeles',
  dataSourceUrls: ['https://example.com'],
};

const mockPropositions = [
  {
    externalId: 'prop-1',
    title: 'Test Proposition 1',
    summary: 'Summary 1',
    fullText: 'Full text 1',
    status: 'pending',
    electionDate: new Date('2024-11-05'),
    sourceUrl: 'https://example.com/prop-1',
  },
];

const mockMeetings = [
  {
    externalId: 'meeting-1',
    title: 'City Council Meeting',
    body: 'City Council',
    scheduledAt: new Date('2024-01-15T10:00:00Z'),
    location: 'City Hall',
    agendaUrl: 'https://example.com/agenda',
    videoUrl: 'https://example.com/video',
  },
];

const mockRepresentatives = [
  {
    externalId: 'rep-1',
    name: 'John Doe',
    chamber: 'Senate',
    district: 'District 1',
    party: 'Independent',
    photoUrl: 'https://example.com/photo.jpg',
    contactInfo: { email: 'john@example.com' },
  },
];

function createMockPlugin(): jest.Mocked<IRegionPlugin> {
  return {
    getName: jest.fn().mockReturnValue('test-provider'),
    getVersion: jest.fn().mockReturnValue('1.0.0'),
    getRegionInfo: jest.fn().mockReturnValue(mockRegionInfo),
    getSupportedDataTypes: jest
      .fn()
      .mockReturnValue([
        DataType.PROPOSITIONS,
        DataType.MEETINGS,
        DataType.REPRESENTATIVES,
      ]),
    fetchPropositions: jest.fn().mockResolvedValue(mockPropositions),
    fetchMeetings: jest.fn().mockResolvedValue(mockMeetings),
    fetchRepresentatives: jest.fn().mockResolvedValue(mockRepresentatives),
    initialize: jest.fn().mockResolvedValue(undefined),
    healthCheck: jest.fn().mockResolvedValue({
      healthy: true,
      message: 'OK',
      lastCheck: new Date(),
    }),
    destroy: jest.fn().mockResolvedValue(undefined),
  };
}

function createMockCache() {
  return {
    get: jest.fn().mockResolvedValue(undefined),
    set: jest.fn().mockResolvedValue(undefined),
    has: jest.fn().mockResolvedValue(false),
    delete: jest.fn().mockResolvedValue(true),
    clear: jest.fn().mockResolvedValue(undefined),
    keys: jest.fn().mockResolvedValue([]),
    size: 0,
    destroy: jest.fn().mockResolvedValue(undefined),
  };
}

// ─── Core RegionSyncService tests ─────────────────────────────────────────────

describe('RegionSyncService', () => {
  let civicsSync: CivicsSyncService;
  let service: RegionSyncService;
  let mockDb: MockDbClient;
  let mockPlugin: jest.Mocked<IRegionPlugin>;
  let mockRegistry: MockPluginRegistry;
  let mockCache: ReturnType<typeof createMockCache>;

  beforeEach(async () => {
    mockDb = createMockDbService();
    mockPlugin = createMockPlugin();
    mockCache = createMockCache();

    const localRegistered: RegisteredPlugin = {
      name: 'test-provider',
      instance: mockPlugin,
      status: 'active',
      loadedAt: new Date(),
    };

    mockRegistry = {
      register: jest.fn().mockResolvedValue(undefined),
      unregister: jest.fn().mockResolvedValue(undefined),
      getActive: jest.fn().mockReturnValue(mockPlugin),
      registerLocal: jest.fn().mockResolvedValue(undefined),
      replaceLocal: jest.fn().mockResolvedValue(undefined),
      registerFederal: jest.fn().mockResolvedValue(undefined),
      getLocal: jest.fn().mockReturnValue(mockPlugin),
      getFederal: jest.fn().mockReturnValue(undefined),
      getAll: jest.fn().mockReturnValue([localRegistered]),
      getStatePlugins: jest.fn().mockReturnValue([localRegistered]),
      getActiveName: jest.fn().mockReturnValue('test-provider'),
      hasActive: jest.fn().mockReturnValue(true),
      getHealth: jest.fn(),
      getStatus: jest.fn(),
      onModuleDestroy: jest.fn(),
    };

    const mockLoader: MockPluginLoader = {
      loadPlugin: jest.fn().mockResolvedValue(mockPlugin),
      buildPlugin: jest.fn().mockReturnValue(mockPlugin),
      loadFederalPlugin: jest.fn().mockResolvedValue(mockPlugin),
      unloadPlugin: jest.fn().mockResolvedValue(undefined),
    };

    mockDb.regionPlugin.findMany.mockResolvedValue([]);
    mockDb.regionPlugin.findUnique.mockResolvedValue(null);
    mockDb.regionPlugin.upsert.mockResolvedValue({} as never);

    mockDb.proposition.findMany.mockResolvedValue([]);
    mockDb.proposition.updateMany.mockResolvedValue({ count: 0 } as never);
    mockDb.meeting.findMany.mockResolvedValue([]);
    mockDb.representative.findMany.mockResolvedValue([]);
    mockDb.civicsBlock.findMany.mockResolvedValue([]);

    mockDb.committee.findMany.mockResolvedValue([]);
    mockDb.committee.findUnique.mockResolvedValue(null);
    mockDb.committee.count.mockResolvedValue(0);
    mockDb.committee.upsert.mockResolvedValue({} as never);
    mockDb.committee.create.mockResolvedValue({} as never);

    mockDb.contribution.findMany.mockResolvedValue([]);
    mockDb.contribution.findUnique.mockResolvedValue(null);
    mockDb.contribution.count.mockResolvedValue(0);
    mockDb.contribution.upsert.mockResolvedValue({} as never);

    mockDb.expenditure.findMany.mockResolvedValue([]);
    mockDb.expenditure.findUnique.mockResolvedValue(null);
    mockDb.expenditure.count.mockResolvedValue(0);
    mockDb.expenditure.upsert.mockResolvedValue({} as never);

    mockDb.independentExpenditure.findMany.mockResolvedValue([]);
    mockDb.independentExpenditure.findUnique.mockResolvedValue(null);
    mockDb.independentExpenditure.count.mockResolvedValue(0);
    mockDb.independentExpenditure.upsert.mockResolvedValue({} as never);

    (mockDb.$transaction as jest.Mock).mockImplementation(
      async (operations: Promise<unknown>[]) => {
        return Promise.all(operations);
      },
    );

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        { provide: REGION_CACHE, useValue: mockCache },
        RegionCacheService,
        { provide: PluginLoaderService, useValue: mockLoader },
        { provide: PluginRegistryService, useValue: mockRegistry },
        { provide: DbService, useValue: mockDb },
        RegionSyncService,
        PropositionsSyncService,
        MeetingsSyncService,
        RepresentativesSyncService,
        CampaignFinanceSyncService,
        CivicsSyncService,
        RegionPluginService,
      ],
    }).compile();

    service = module.get<RegionSyncService>(RegionSyncService);
    civicsSync = module.get(CivicsSyncService);
    await service.onModuleInit();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('county statistics (#1485)', () => {
    const syncCountyStatistics = (provider: unknown) =>
      (
        service as unknown as {
          syncCountyStatistics: (p: unknown) => Promise<unknown>;
        }
      ).syncCountyStatistics(provider);
    const source = {
      url: 'https://stats.example.gov/counties.csv',
      dataType: 'county_statistics',
    };

    it("syncs the region's sources under the active state's codes", async () => {
      const statistics = {
        sync: jest
          .fn()
          .mockResolvedValue({ created: 8, updated: 0, skipped: 0 }),
      };
      Object.assign(service, { countyStatistics: statistics });
      mockRegistry.getActive.mockReturnValue({
        getRegionInfo: () => ({ stateCode: 'XS', fipsCode: '98' }),
      });

      const result = await syncCountyStatistics({
        getDataSources: () => [source],
      });

      expect(statistics.sync).toHaveBeenCalledWith([source], {
        stateCode: 'XS',
        stateFips: '98',
      });
      expect(result).toEqual({
        processed: 8,
        created: 8,
        updated: 0,
        skipped: 0,
      });
    });

    it('skips a region with no county_statistics sources', async () => {
      const statistics = { sync: jest.fn() };
      Object.assign(service, { countyStatistics: statistics });
      expect(await syncCountyStatistics({ getDataSources: () => [] })).toEqual({
        processed: 0,
        created: 0,
        updated: 0,
        skipped: 0,
      });
      expect(statistics.sync).not.toHaveBeenCalled();
    });

    it('refuses without the active state', async () => {
      Object.assign(service, { countyStatistics: { sync: jest.fn() } });
      mockRegistry.getActive.mockReturnValue({ getRegionInfo: () => ({}) });
      await expect(
        syncCountyStatistics({ getDataSources: () => [source] }),
      ).rejects.toThrow(
        "needs a state region's stateCode and two-digit fipsCode",
      );
    });

    it("files under the synced plugin's own state before the active one", async () => {
      const statistics = {
        sync: jest
          .fn()
          .mockResolvedValue({ created: 0, updated: 0, skipped: 0 }),
      };
      Object.assign(service, { countyStatistics: statistics });
      mockRegistry.getActive.mockReturnValue({
        getRegionInfo: () => ({ stateCode: 'XS', fipsCode: '98' }),
      });
      await syncCountyStatistics({
        getDataSources: () => [source],
        getRegionInfo: () => ({ stateCode: 'XT', fipsCode: '97' }),
      });
      expect(statistics.sync).toHaveBeenCalledWith([source], {
        stateCode: 'XT',
        stateFips: '97',
      });
    });

    it('accepts only a state: a two-letter code and a two-digit FIPS', () => {
      expect(statisticsScopeOf({ stateCode: 'XS', fipsCode: '98' })).toEqual({
        stateCode: 'XS',
        stateFips: '98',
      });
      // A county plugin has no state row to file.
      expect(() =>
        statisticsScopeOf({ stateCode: 'XS', fipsCode: '98001' }),
      ).toThrow();
      expect(() => statisticsScopeOf({ fipsCode: '98' })).toThrow();
      expect(() => statisticsScopeOf(undefined)).toThrow();
    });
  });

  describe('election calendar (#1496)', () => {
    type Calendar = { write: jest.Mock };
    const syncElectionDates = (provider: unknown, pipelineJobId?: string) =>
      (
        service as unknown as {
          syncElectionDates: (p: unknown, id?: string) => Promise<unknown>;
        }
      ).syncElectionDates(provider, pipelineJobId);
    const withCalendar = (calendar: Calendar | undefined) =>
      Object.assign(service, { electionCalendar: calendar });

    const ELECTION = {
      name: 'General Election',
      kind: 'general',
      date: '2028-11-07',
      registrationDeadline: '2028-10-23',
      sourceUrl: 'https://elections.example.gov/g/key-dates',
    };

    it("fetches the plugin's election dates and writes them as its state's", async () => {
      const calendar = {
        write: jest
          .fn()
          .mockResolvedValue({ created: 1, updated: 0, skipped: 0 }),
      };
      withCalendar(calendar);
      const fetchElectionDates = jest.fn().mockResolvedValue([ELECTION]);

      const result = await syncElectionDates(
        { fetchElectionDates, getRegionInfo: () => ({ fipsCode: '06' }) },
        'job-1',
      );

      expect(fetchElectionDates).toHaveBeenCalledWith('job-1');
      expect(calendar.write).toHaveBeenCalledWith([ELECTION], {
        stateFips: '06',
        fips: null,
      });
      expect(result).toEqual({
        processed: 1,
        created: 1,
        updated: 0,
        skipped: 0,
      });
    });

    it('fails a plugin that claims election dates but cannot fetch them (#1646)', async () => {
      const calendar = { write: jest.fn() };
      withCalendar(calendar);
      await expect(syncElectionDates({})).rejects.toThrow(
        "Election calendar sync is not wired: the region plugin's fetchElectionDates is not provided",
      );
      expect(calendar.write).not.toHaveBeenCalled();
    });

    it("files a county plugin's elections under that county, not the active state", async () => {
      const calendar = {
        write: jest
          .fn()
          .mockResolvedValue({ created: 1, updated: 0, skipped: 0 }),
      };
      withCalendar(calendar);
      mockRegistry.getActive.mockReturnValue({
        getRegionInfo: () => ({ fipsCode: '06' }),
      });
      await syncElectionDates({
        fetchElectionDates: jest.fn().mockResolvedValue([ELECTION]),
        getRegionInfo: () => ({ fipsCode: '06097' }),
      });
      expect(calendar.write).toHaveBeenCalledWith([ELECTION], {
        stateFips: '06',
        fips: '06097',
      });
    });

    it('refuses to file elections with no state or county code', async () => {
      withCalendar({ write: jest.fn() });
      mockRegistry.getActive.mockReturnValue({ getRegionInfo: () => ({}) });
      await expect(
        syncElectionDates({ fetchElectionDates: jest.fn() }),
      ).rejects.toThrow('needs a state or county fipsCode');
    });

    it('files by the shape of the code: a state, a county, or neither', () => {
      expect(electionScopeOf('06')).toEqual({ stateFips: '06', fips: null });
      expect(electionScopeOf('06097')).toEqual({
        stateFips: '06',
        fips: '06097',
      });
      expect(() => electionScopeOf('0609')).toThrow();
      expect(() => electionScopeOf(undefined)).toThrow();
    });
  });

  describe('civics re-extraction (K1) and cancellation (S3)', () => {
    const syncCivics = (
      pipelineJobId?: string,
      archiveOptions?: { resetWatermark?: boolean },
    ) =>
      (
        service as unknown as {
          syncCivics: (
            p: unknown,
            id?: string,
            a?: unknown,
          ) => Promise<unknown>;
        }
      ).syncCivics({}, pipelineJobId, archiveOptions);

    it("forces civics past its skip records on the sync's resetWatermark, and passes the run's job id", async () => {
      const sync = jest
        .spyOn(civicsSync, 'sync')
        .mockResolvedValue({ processed: 0, created: 0, updated: 0 });

      await syncCivics('job-1', { resetWatermark: true });
      await syncCivics();

      expect(sync.mock.calls.map((c) => c[2])).toEqual([
        { reextract: true, pipelineJobId: 'job-1' },
        { reextract: false, pipelineJobId: undefined },
      ]);
    });
  });

  it('fetches civics pages as bytes, labelled civics (S3)', async () => {
    const sync = jest
      .spyOn(civicsSync, 'sync')
      .mockResolvedValue({ processed: 0, created: 0, updated: 0 });
    const fetchBytes = jest
      .spyOn(resilientFetch, 'fetchBytesWithRetry')
      .mockResolvedValue({
        body: Buffer.from(''),
        contentType: 'text/html',
        fetchedAt: '2026-10-24T00:00:00.000Z',
      });
    await (
      service as unknown as { syncCivics: (p: unknown) => Promise<unknown> }
    ).syncCivics({});

    const helpers = sync.mock.calls[0][1];
    await helpers.fetchUrlBytes('https://www.senate.ca.gov/x');

    expect(fetchBytes).toHaveBeenCalledWith(
      'https://www.senate.ca.gov/x',
      expect.objectContaining({ dataType: 'civics' }),
    );
    fetchBytes.mockRestore();
  });

  describe('getRegionInfo', () => {
    it('should return region info with supported data types', () => {
      const info = service.getRegionInfo();

      expect(info.id).toBe('test-region');
      expect(info.name).toBe('Test Region');
      expect(info.description).toBeDefined();
      expect(info.timezone).toBe('America/Los_Angeles');
      expect(info.supportedDataTypes).toHaveLength(3);
    });
  });

  describe('active-plugin hot-swap (#796)', () => {
    it('re-queries region_plugins and swaps the active local plugin on refresh', async () => {
      mockDb.regionPlugin.findMany.mockClear();
      mockRegistry.unregister.mockClear();
      mockDb.regionPlugin.findMany.mockResolvedValueOnce([
        { name: 'california', config: { v: 'changed' }, parentRegionId: null },
      ] as never);

      await service.refreshActiveLocalPlugin();

      // Re-reads the enabled rows
      expect(mockDb.regionPlugin.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { enabled: true, name: { not: 'federal' } },
        }),
      );
      // Swapped in one step (S2) — never torn down first, which left the
      // registry empty under any sync running beside the refresh.
      expect(mockRegistry.replaceLocal).toHaveBeenCalled();
      expect(mockRegistry.unregister).not.toHaveBeenCalled();
    });

    it('setRegionPluginEnabled triggers a hot-swap after the DB update', async () => {
      mockDb.regionPlugin.update.mockResolvedValue({
        name: 'california',
        displayName: 'California',
        description: null,
        version: '1.0.0',
        enabled: true,
        parentRegionId: null,
        fipsCode: '06',
      } as never);
      mockDb.regionPlugin.findMany.mockClear();

      await service.setRegionPluginEnabled('california', true);

      // The findMany after the update is the refresh — proves the in-memory
      // pointer hot-swaps without a service restart.
      expect(mockDb.regionPlugin.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { enabled: true, name: { not: 'federal' } },
        }),
      );
    });

    it('throws when no local plugin is available after refresh', async () => {
      mockRegistry.getLocal.mockReturnValueOnce(undefined);
      mockDb.regionPlugin.findMany.mockResolvedValueOnce([
        { name: 'california', config: { v: 'changed' }, parentRegionId: null },
      ] as never);

      await expect(service.refreshActiveLocalPlugin()).rejects.toThrow(
        /No local region plugin available/,
      );
    });

    it('setRegionPluginEnabled triggers a hot-swap when disabling a plugin', async () => {
      // Same shape as the enable test — proves the refresh fires regardless
      // of direction, not just when enabled flips true.
      mockDb.regionPlugin.update.mockResolvedValue({
        name: 'california',
        displayName: 'California',
        description: null,
        version: '1.0.0',
        enabled: false,
        parentRegionId: null,
        fipsCode: '06',
      } as never);
      mockDb.regionPlugin.findMany.mockClear();
      mockRegistry.replaceLocal.mockClear();
      // Disabling it changes the enabled set the refresh reads.
      mockDb.regionPlugin.findMany.mockResolvedValueOnce([
        { name: 'sonoma', config: {}, parentRegionId: 'california' },
      ] as never);

      await service.setRegionPluginEnabled('california', false);

      expect(mockRegistry.replaceLocal).toHaveBeenCalled();
      expect(mockDb.regionPlugin.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { enabled: true, name: { not: 'federal' } },
        }),
      );
    });

    it('syncAll() re-reads enabled plugins before dispatch — closes worker-process drift', async () => {
      // The region-worker is a separate Nest instance with its own in-memory
      // PluginRegistry. When an admin enables a plugin via the region
      // service's mutation, the worker's registry doesn't see it until the
      // next process restart — silently producing "Processed 0 data type(s)"
      // syncs. Guard: every syncAll() must re-read the DB before dispatch.
      mockDb.regionPlugin.findMany.mockClear();

      await service.syncAll();

      expect(mockDb.regionPlugin.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { enabled: true, name: { not: 'federal' } },
        }),
      );
    });

    it('back-to-back toggles end in the state of the last call', async () => {
      // Two rapid awaits — the in-memory state after the second resolve
      // should reflect the second call's enabled value, not the first. This
      // smoke-tests that the refresh doesn't have an order-of-operations
      // bug where the first refresh's tail races with the second's head.
      mockDb.regionPlugin.update.mockResolvedValue({
        name: 'california',
        displayName: 'California',
        description: null,
        version: '1.0.0',
        enabled: true,
        parentRegionId: null,
        fipsCode: '06',
      } as never);
      // Clear the boot-time refresh that beforeEach() already triggered.
      mockRegistry.replaceLocal.mockClear();
      mockDb.regionPlugin.findMany.mockClear();
      // Each toggle changes the enabled set the refresh reads.
      mockDb.regionPlugin.findMany
        .mockResolvedValueOnce([
          { name: 'sonoma', config: {}, parentRegionId: 'california' },
        ] as never)
        .mockResolvedValueOnce([
          { name: 'california', config: {}, parentRegionId: null },
        ] as never);

      await service.setRegionPluginEnabled('california', false);
      await service.setRegionPluginEnabled('california', true);

      // Two toggles → two swaps + two findMany cycles.
      expect(mockRegistry.replaceLocal).toHaveBeenCalledTimes(2);
      expect(mockDb.regionPlugin.findMany).toHaveBeenCalledTimes(2);
    });
  });

  describe('cascade enable/disable (#886)', () => {
    // A parent row for the primary `update` to resolve to. `enabled` is
    // overridden per-test to match the direction under test.
    const parentRow = (enabled: boolean) =>
      ({
        name: 'california',
        displayName: 'California',
        description: null,
        version: '1.0.0',
        enabled,
        parentRegionId: null,
        fipsCode: '06',
      }) as never;

    it('cascade:true enable also enables every descendant via updateMany', async () => {
      mockDb.regionPlugin.update.mockResolvedValue(parentRow(true));
      mockDb.regionPlugin.updateMany.mockResolvedValue({ count: 58 } as never);

      const result = await service.setRegionPluginEnabled(
        'california',
        true,
        true,
      );

      // Descendants matched by parentRegionId === parent's name; federal is
      // excluded for symmetry with fetchLocalPluginConfigs.
      expect(mockDb.regionPlugin.updateMany).toHaveBeenCalledWith({
        where: { parentRegionId: 'california', name: { not: 'federal' } },
        data: { enabled: true },
      });
      expect(result.cascadedCount).toBe(58);
    });

    it('cascade:true disable also disables every descendant', async () => {
      mockDb.regionPlugin.update.mockResolvedValue(parentRow(false));
      mockDb.regionPlugin.updateMany.mockResolvedValue({ count: 58 } as never);

      const result = await service.setRegionPluginEnabled(
        'california',
        false,
        true,
      );

      expect(mockDb.regionPlugin.updateMany).toHaveBeenCalledWith({
        where: { parentRegionId: 'california', name: { not: 'federal' } },
        data: { enabled: false },
      });
      expect(result.cascadedCount).toBe(58);
    });

    it('cascade on a leaf (no descendants) is a no-op count of 0, not an error', async () => {
      mockDb.regionPlugin.update.mockResolvedValue(parentRow(true));
      mockDb.regionPlugin.updateMany.mockResolvedValue({ count: 0 } as never);

      const result = await service.setRegionPluginEnabled(
        'california-sonoma',
        true,
        true,
      );

      expect(result.cascadedCount).toBe(0);
    });

    it('default (no cascade) leaves single-row behavior unchanged — updateMany not called', async () => {
      mockDb.regionPlugin.update.mockResolvedValue(parentRow(true));
      mockDb.regionPlugin.updateMany.mockClear();

      const result = await service.setRegionPluginEnabled('california', true);

      expect(mockDb.regionPlugin.updateMany).not.toHaveBeenCalled();
      expect(result.cascadedCount).toBe(0);
    });

    it('cascade write lands before the hot-swap refresh so children are picked up', async () => {
      // Ordering guard: the cascade updateMany must run BEFORE the
      // refreshActiveLocalPlugin() findMany, otherwise the single hot-swap
      // would re-read the DB before the children were toggled.
      mockDb.regionPlugin.update.mockResolvedValue(parentRow(true));
      mockDb.regionPlugin.updateMany.mockResolvedValue({ count: 3 } as never);
      mockDb.regionPlugin.updateMany.mockClear();
      mockDb.regionPlugin.findMany.mockClear();

      await service.setRegionPluginEnabled('california', true, true);

      const updateManyOrder = (mockDb.regionPlugin.updateMany as jest.Mock).mock
        .invocationCallOrder[0];
      const findManyOrder = (mockDb.regionPlugin.findMany as jest.Mock).mock
        .invocationCallOrder[0];
      expect(updateManyOrder).toBeLessThan(findManyOrder);
    });
  });

  describe('votes extraction (#889)', () => {
    // Access the private methods under test via a narrow cast — same
    // approach the status-recheck suite uses for fetchUrlText.
    type VotesInternals = {
      flattenRollCall: (
        raw: unknown,
        billExternalId: string,
        sourceUrl: string,
      ) => Array<{
        representativeName: string;
        chamber: string;
        position: string;
        voteDate: Date;
        motionText?: string;
      }>;
      extractVotesOnlyPage: (
        regionId: string,
        sourceUrl: string,
        ds: Record<string, unknown>,
        repIndex: Map<string, { id: string; chamber: string }>,
      ) => Promise<{ outcome: string; count: number }>;
      promptClient?: unknown;
      llm?: unknown;
    };

    const internals = () => service as unknown as VotesInternals;
    const VOTES_URL =
      'https://leginfo.legislature.ca.gov/faces/billVotesClient.xhtml?bill_id=202520260AB42';

    describe('flattenRollCall', () => {
      it('flattens chamber roll-call records into per-member rows', () => {
        const raw = {
          billId: '202520260AB42',
          votes: [
            {
              chamber: 'Assembly',
              date: '2025-05-01',
              motionText: 'Do Pass',
              yesCount: 2,
              noCount: 1,
              members: [
                { name: 'Alice Smith', position: 'yes', party: 'D' },
                { name: 'Bob Jones', position: 'no', party: 'R' },
              ],
            },
          ],
        };

        const flat = internals().flattenRollCall(
          raw,
          '202520260AB42',
          VOTES_URL,
        );

        expect(flat).toHaveLength(2);
        expect(flat[0]).toMatchObject({
          representativeName: 'Alice Smith',
          chamber: 'Assembly',
          position: 'yes',
          motionText: 'Do Pass',
        });
        expect(flat[0].voteDate).toEqual(new Date('2025-05-01'));
        expect(flat[1].position).toBe('no');
      });

      it('returns [] for { skip: true }', () => {
        expect(
          internals().flattenRollCall({ skip: true }, 'AB42', VOTES_URL),
        ).toEqual([]);
      });

      it('returns [] when votes array is absent', () => {
        expect(internals().flattenRollCall({}, 'AB42', VOTES_URL)).toEqual([]);
      });

      it('drops members with unrecognized or missing positions, never fabricates', () => {
        const raw = {
          votes: [
            {
              chamber: 'Senate',
              date: '2025-06-02',
              members: [
                { name: 'Valid Yes', position: 'YES' }, // normalized
                { name: 'Bad Position', position: 'maybe' }, // dropped
                { name: 'No Position' }, // dropped
                { position: 'yes' }, // no name → dropped
              ],
            },
          ],
        };

        const flat = internals().flattenRollCall(raw, 'AB1', VOTES_URL);

        expect(flat).toHaveLength(1);
        expect(flat[0]).toMatchObject({
          representativeName: 'Valid Yes',
          position: 'yes',
        });
      });

      it('normalizes position casing and separators (NO_VOTE / no-vote → no_vote)', () => {
        const raw = {
          votes: [
            {
              chamber: 'Assembly',
              date: '2025-01-01',
              members: [
                { name: 'A', position: 'NO_VOTE' },
                { name: 'B', position: 'no-vote' },
              ],
            },
          ],
        };

        const flat = internals().flattenRollCall(raw, 'AB1', VOTES_URL);
        expect(flat.map((v) => v.position)).toEqual(['no_vote', 'no_vote']);
      });

      it('drops a record with a missing date — never emits an Invalid Date (NOT NULL column guard)', () => {
        // Without this guard, new Date(NaN) would reach a NOT NULL @db.Date
        // column and abort createMany for the WHOLE bill (#889 B1).
        const raw = {
          votes: [
            {
              chamber: 'Assembly',
              // no date
              members: [{ name: 'Alice Smith', position: 'yes' }],
            },
          ],
        };
        expect(internals().flattenRollCall(raw, 'AB1', VOTES_URL)).toEqual([]);
      });

      it('drops a record with an unparseable date, keeps records with a valid one', () => {
        const raw = {
          votes: [
            {
              chamber: 'Assembly',
              date: 'pending',
              members: [{ name: 'Bad Date', position: 'yes' }],
            },
            {
              chamber: 'Senate',
              date: '2025-06-02',
              members: [{ name: 'Good Date', position: 'no' }],
            },
          ],
        };

        const flat = internals().flattenRollCall(raw, 'AB1', VOTES_URL);
        expect(flat).toHaveLength(1);
        expect(flat[0].representativeName).toBe('Good Date');
        expect(flat.every((v) => !Number.isNaN(v.voteDate.getTime()))).toBe(
          true,
        );
      });
    });

    describe('extractVotesOnlyPage outcomes', () => {
      const ds = {};
      const repIndex = new Map<string, { id: string; chamber: string }>();

      const setProviders = (rollCallJson: string) => {
        internals().promptClient = {
          getBillVotesExtractionPrompt: jest
            .fn()
            .mockResolvedValue({ promptText: 'PROMPT' }),
        };
        internals().llm = {
          generate: jest.fn().mockResolvedValue({ text: rollCallJson }),
        };
      };

      const stubFetch = () =>
        jest
          .spyOn(
            service as unknown as {
              fetchUrlText: (u: string) => Promise<string>;
            },
            'fetchUrlText',
          )
          .mockResolvedValue('<html>Ayes Count 79</html>');

      it('returns providers-unavailable when promptClient/llm are unset', async () => {
        internals().promptClient = undefined;
        internals().llm = undefined;

        const res = await internals().extractVotesOnlyPage(
          'california',
          VOTES_URL,
          ds,
          repIndex,
        );
        expect(res.outcome).toBe('providers-unavailable');
      });

      it('returns no-bill-id when the URL lacks a bill_id param', async () => {
        setProviders('{}');
        const res = await internals().extractVotesOnlyPage(
          'california',
          'https://leginfo.ca.gov/faces/billVotesClient.xhtml',
          ds,
          repIndex,
        );
        expect(res.outcome).toBe('no-bill-id');
      });

      it('returns shell-missing when no bill row exists for the bill_id', async () => {
        setProviders('{}');
        mockDb.bill.findUnique.mockResolvedValue(null);

        const res = await internals().extractVotesOnlyPage(
          'california',
          VOTES_URL,
          ds,
          repIndex,
        );
        expect(res.outcome).toBe('shell-missing');
      });

      it('upserts votes and returns votes-upserted with a count when the page has a roll-call', async () => {
        setProviders(
          JSON.stringify({
            billId: '202520260AB42',
            votes: [
              {
                chamber: 'Assembly',
                date: '2025-05-01',
                motionText: 'Do Pass',
                members: [
                  { name: 'Alice Smith', position: 'yes' },
                  { name: 'Bob Jones', position: 'no' },
                ],
              },
            ],
          }),
        );
        mockDb.bill.findUnique.mockResolvedValue({ id: 'bill-uuid' } as never);
        const fetchSpy = stubFetch();

        const res = await internals().extractVotesOnlyPage(
          'california',
          VOTES_URL,
          ds,
          repIndex,
        );

        expect(res).toEqual({ outcome: 'votes-upserted', count: 2 });
        expect(mockDb.billVote.createMany).toHaveBeenCalled();
        fetchSpy.mockRestore();
      });

      it('uses the votes-specific prompt, NOT getBillExtractionPrompt (#889 core defect)', async () => {
        setProviders(JSON.stringify({ skip: true }));
        mockDb.bill.findUnique.mockResolvedValue({ id: 'bill-uuid' } as never);
        const fetchSpy = stubFetch();

        await internals().extractVotesOnlyPage(
          'california',
          VOTES_URL,
          ds,
          repIndex,
        );

        const pc = internals().promptClient as {
          getBillVotesExtractionPrompt: jest.Mock;
        };
        expect(pc.getBillVotesExtractionPrompt).toHaveBeenCalledWith(
          expect.objectContaining({ billId: '202520260AB42' }),
        );
        fetchSpy.mockRestore();
      });

      it('passes the votes request timeout (BILL_VOTES_REQUEST_TIMEOUT_MS default 150s), not the 60s provider default (#897)', async () => {
        setProviders(JSON.stringify({ skip: true }));
        mockDb.bill.findUnique.mockResolvedValue({ id: 'bill-uuid' } as never);
        const fetchSpy = stubFetch();

        await internals().extractVotesOnlyPage(
          'california',
          VOTES_URL,
          ds,
          repIndex,
        );

        const generate = (internals().llm as { generate: jest.Mock }).generate;
        expect(generate).toHaveBeenCalledWith(
          'PROMPT',
          expect.objectContaining({ requestTimeoutMs: 150_000 }),
        );
        fetchSpy.mockRestore();
      });

      it('lets a per-source DataSourceConfig.llmRequestTimeoutMs override the default (#897)', async () => {
        setProviders(JSON.stringify({ skip: true }));
        mockDb.bill.findUnique.mockResolvedValue({ id: 'bill-uuid' } as never);
        const fetchSpy = stubFetch();

        await internals().extractVotesOnlyPage(
          'california',
          VOTES_URL,
          { llmRequestTimeoutMs: 90_000 },
          repIndex,
        );

        const generate = (internals().llm as { generate: jest.Mock }).generate;
        expect(generate).toHaveBeenCalledWith(
          'PROMPT',
          expect.objectContaining({ requestTimeoutMs: 90_000 }),
        );
        fetchSpy.mockRestore();
      });

      it('returns no-votes-on-page when extraction yields an empty roll-call', async () => {
        setProviders(JSON.stringify({ skip: true }));
        mockDb.bill.findUnique.mockResolvedValue({ id: 'bill-uuid' } as never);
        const fetchSpy = stubFetch();

        const res = await internals().extractVotesOnlyPage(
          'california',
          VOTES_URL,
          ds,
          repIndex,
        );
        expect(res.outcome).toBe('no-votes-on-page');
        expect(mockDb.billVote.createMany).not.toHaveBeenCalled();
        fetchSpy.mockRestore();
      });

      it('returns fetch-failed when the votes page fetch throws', async () => {
        setProviders('{}');
        mockDb.bill.findUnique.mockResolvedValue({ id: 'bill-uuid' } as never);
        const fetchSpy = jest
          .spyOn(
            service as unknown as {
              fetchUrlText: (u: string) => Promise<string>;
            },
            'fetchUrlText',
          )
          .mockRejectedValue(new Error('503'));

        const res = await internals().extractVotesOnlyPage(
          'california',
          VOTES_URL,
          ds,
          repIndex,
        );
        expect(res.outcome).toBe('fetch-failed');
        fetchSpy.mockRestore();
      });

      it('returns extraction-empty when the LLM output has no JSON object (truncation) (#894)', async () => {
        // Truncated mid-object → no balanced {…} → extractJsonObjectSlice
        // returns undefined. This is the dominant maxTokens-truncation shape.
        setProviders('{"votes": [{"chamber": "Assembly", "members": [');
        mockDb.bill.findUnique.mockResolvedValue({ id: 'bill-uuid' } as never);
        const fetchSpy = stubFetch();

        const res = await internals().extractVotesOnlyPage(
          'california',
          VOTES_URL,
          ds,
          repIndex,
        );
        expect(res.outcome).toBe('extraction-empty');
        expect(mockDb.billVote.createMany).not.toHaveBeenCalled();
        fetchSpy.mockRestore();
      });

      it('returns extraction-unparseable when a balanced slice is invalid JSON (#894)', async () => {
        // Balanced braces but invalid contents → slice returned, JSON.parse
        // throws → distinct from the empty case.
        setProviders('{"votes": [1 2 3]}');
        mockDb.bill.findUnique.mockResolvedValue({ id: 'bill-uuid' } as never);
        const fetchSpy = stubFetch();

        const res = await internals().extractVotesOnlyPage(
          'california',
          VOTES_URL,
          ds,
          repIndex,
        );
        expect(res.outcome).toBe('extraction-unparseable');
        expect(mockDb.billVote.createMany).not.toHaveBeenCalled();
        fetchSpy.mockRestore();
      });

      it('defaults votes-extraction maxTokens to 8000 (#894)', async () => {
        setProviders(JSON.stringify({ votes: [] }));
        mockDb.bill.findUnique.mockResolvedValue({ id: 'bill-uuid' } as never);
        const fetchSpy = stubFetch();

        await internals().extractVotesOnlyPage(
          'california',
          VOTES_URL,
          ds,
          repIndex,
        );
        const generate = (internals().llm as { generate: jest.Mock }).generate;
        expect(generate).toHaveBeenCalledWith(
          expect.any(String),
          expect.objectContaining({ maxTokens: 8000 }),
        );
        fetchSpy.mockRestore();
      });

      it('lets a per-source llmMaxTokens override the default (#894)', async () => {
        setProviders(JSON.stringify({ votes: [] }));
        mockDb.bill.findUnique.mockResolvedValue({ id: 'bill-uuid' } as never);
        const fetchSpy = stubFetch();

        await internals().extractVotesOnlyPage(
          'california',
          VOTES_URL,
          { llmMaxTokens: 12000 },
          repIndex,
        );
        const generate = (internals().llm as { generate: jest.Mock }).generate;
        expect(generate).toHaveBeenCalledWith(
          expect.any(String),
          expect.objectContaining({ maxTokens: 12000 }),
        );
        fetchSpy.mockRestore();
      });
    });

    describe('runVotesPhase — throughput (#892)', () => {
      type RunVotesFn = (
        regionId: string,
        allVotesUrls: Array<{ url: string; ds: Record<string, unknown> }>,
        repIndex: Map<string, { id: string; chamber: string }>,
      ) => Promise<{ updated: number }>;

      const repIndex = new Map<string, { id: string; chamber: string }>();

      const callRunVotes = (urls: string[]): Promise<{ updated: number }> =>
        (
          service as unknown as { runVotesPhase: RunVotesFn }
        ).runVotesPhase.bind(service)(
          'california',
          urls.map((url) => ({ url, ds: {} })),
          repIndex,
        );

      const setConcurrency = (n: number) => {
        (
          service as unknown as { billVotesConcurrency: number }
        ).billVotesConcurrency = n;
      };

      const mkUrls = (n: number) =>
        Array.from(
          { length: n },
          (_, i) =>
            `https://leginfo.legislature.ca.gov/faces/billVotesClient.xhtml?bill_id=2025202600AB${i}`,
        );

      /** Spy extractVotesOnlyPage, tracking max concurrent in-flight calls. */
      const spyExtract = (outcomes?: string[]) => {
        let inFlight = 0;
        let maxInFlight = 0;
        let call = 0;
        jest
          .spyOn(
            service as unknown as {
              extractVotesOnlyPage: (...a: unknown[]) => Promise<unknown>;
            },
            'extractVotesOnlyPage',
          )
          .mockImplementation(async () => {
            inFlight++;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise((r) => setTimeout(r, 5));
            inFlight--;
            const outcome = outcomes ? outcomes[call++] : 'votes-upserted';
            return { outcome, count: outcome === 'votes-upserted' ? 3 : 0 };
          });
        return { getMax: () => maxInFlight };
      };

      it('runs bills in parallel batches when concurrency > 1 (max in-flight == concurrency)', async () => {
        setConcurrency(3);
        const { getMax } = spyExtract();

        const result = await callRunVotes(mkUrls(7));

        expect(getMax()).toBe(3);
        expect(result.updated).toBe(7);
      });

      it('stays serial by default (max in-flight == 1)', async () => {
        // No setConcurrency → constructor default of 1.
        const { getMax } = spyExtract();

        const result = await callRunVotes(mkUrls(4));

        expect(getMax()).toBe(1);
        expect(result.updated).toBe(4);
      });

      it('keeps the updated tally identical regardless of concurrency', async () => {
        setConcurrency(3);
        // 3 upserted, the rest non-success → only upserts count toward updated.
        spyExtract([
          'votes-upserted',
          'shell-missing',
          'votes-upserted',
          'extraction-failed',
          'votes-upserted',
        ]);

        const result = await callRunVotes(mkUrls(5));

        expect(result.updated).toBe(3);
      });
    });
  });

  // #1600: an enabled county's source declared unavailable stays in its
  // config for the page, but its type must not become a sync job.
  describe('syncableDataTypes with unavailable county sources (#1600)', () => {
    it('leaves out a county type whose only source is unavailable', async () => {
      mockDb.regionPlugin.findMany.mockResolvedValue([
        {
          config: {
            dataSources: [
              { dataType: DataType.MEETINGS, url: 'https://x/m' },
              {
                dataType: DataType.CAMPAIGN_FINANCE,
                url: 'https://netfile.example/SON',
                unavailable: {
                  reason: 'browser-check',
                  checkedOn: '2026-12-17',
                },
              },
            ],
          },
        },
      ] as never);

      const types = await service.syncableDataTypes(SyncDepth.COUNTY);

      expect(types).toEqual([DataType.MEETINGS]);
    });
  });

  describe('syncAll', () => {
    it('should sync all data types from all plugins and return results', async () => {
      const results = await service.syncAll();

      expect(results).toHaveLength(3);
      expect(results[0].dataType).toBe(DataType.PROPOSITIONS);
      expect(results[1].dataType).toBe(DataType.MEETINGS);
      expect(results[2].dataType).toBe(DataType.REPRESENTATIVES);
      expect(mockDb.$transaction).toHaveBeenCalledTimes(3);
      expect(mockRegistry.getStatePlugins).toHaveBeenCalled();
    });

    it('should only sync specified data types when filter is provided', async () => {
      const results = await service.syncAll([DataType.PROPOSITIONS]);

      expect(results).toHaveLength(1);
      expect(results[0].dataType).toBe(DataType.PROPOSITIONS);
      expect(mockDb.$transaction).toHaveBeenCalledTimes(1);
    });

    it('should sync multiple specified data types', async () => {
      const results = await service.syncAll([
        DataType.PROPOSITIONS,
        DataType.MEETINGS,
      ]);

      expect(results).toHaveLength(2);
      expect(results[0].dataType).toBe(DataType.PROPOSITIONS);
      expect(results[1].dataType).toBe(DataType.MEETINGS);
      expect(mockDb.$transaction).toHaveBeenCalledTimes(2);
    });

    // #1600: a run asked for a type whose sources are all declared
    // unavailable says it skipped it, and why, instead of an empty success.
    it('reports a requested type with only unavailable sources as skipped', async () => {
      (
        mockPlugin as unknown as { getUnavailableDataTypes: jest.Mock }
      ).getUnavailableDataTypes = jest
        .fn()
        .mockReturnValue([
          { dataType: DataType.CAMPAIGN_FINANCE, reason: 'browser-check' },
        ]);

      const results = await service.syncAll([DataType.CAMPAIGN_FINANCE]);

      expect(results).toEqual([
        expect.objectContaining({
          dataType: DataType.CAMPAIGN_FINANCE,
          skipped: 'browser-check',
          itemsProcessed: 0,
          errors: [],
        }),
      ]);
      expect(mockDb.$transaction).not.toHaveBeenCalled();
    });

    it('should return empty results when filter matches no supported types', async () => {
      const results = await service.syncAll(['nonexistent_type']);

      expect(results).toHaveLength(0);
      expect(mockDb.$transaction).not.toHaveBeenCalled();
    });

    it('should handle sync errors gracefully', async () => {
      mockPlugin.fetchPropositions.mockRejectedValue(
        new Error('Network error'),
      );

      const results = await service.syncAll();

      expect(results[0].errors).toContain('Network error');
      expect(results[0].itemsProcessed).toBe(0);
    });
  });

  describe('failures are reported as failures (#1646)', () => {
    // This module binds no SCRAPING_PIPELINE, so no county plugin builds.
    function withCounty(config: unknown): void {
      mockDb.regionPlugin.findMany.mockImplementation((async (args: {
        where?: { parentRegionId?: unknown };
      }) =>
        args?.where?.parentRegionId
          ? [{ name: 'example-county', config }]
          : []) as unknown as typeof mockDb.regionPlugin.findMany);
    }
    const countyResults = (results: SyncResult[]) =>
      results.filter((r) => r.regionId === 'example-county');

    it('files a county build failure under each requested type it declares', async () => {
      withCounty({
        regionId: 'example-county',
        dataSources: [
          { dataType: DataType.MEETINGS, url: 'https://m.example.gov' },
          { dataType: DataType.CIVICS, url: 'https://c.example.gov' },
        ],
      });

      const results = countyResults(
        await service.syncAll(
          [DataType.MEETINGS, DataType.BILLS],
          undefined,
          undefined,
          SyncDepth.COUNTY,
        ),
      );

      expect(results).toEqual([
        expect.objectContaining({
          dataType: DataType.MEETINGS,
          itemsProcessed: 0,
          errors: [expect.stringContaining('ScrapingPipelineService')],
        }),
      ]);
    });

    it('never files a build failure under REPRESENTATIVES it was not asked for', async () => {
      withCounty({ regionId: 'example-county', dataSources: 'broken' });

      const results = countyResults(
        await service.syncAll(
          [DataType.MEETINGS],
          undefined,
          undefined,
          SyncDepth.COUNTY,
        ),
      );

      expect(results.map((r) => r.dataType)).toEqual([DataType.MEETINGS]);
      expect(results[0].errors).toHaveLength(1);
    });

    it.each([
      ['propositionsSyncService', DataType.PROPOSITIONS],
      ['meetingsSyncService', DataType.MEETINGS],
      ['representativesSyncService', DataType.REPRESENTATIVES],
    ])(
      'a missing %s fails %s instead of reporting zero',
      async (field, dataType) => {
        Object.assign(service, { [field]: undefined });

        const [result] = await service.syncAll([dataType]);

        expect(result).toEqual(
          expect.objectContaining({
            dataType,
            itemsProcessed: 0,
            errors: [
              expect.stringMatching(/sync is not wired: .* is not provided/),
            ],
          }),
        );
      },
    );

    it.each([
      [
        DataType.CAMPAIGN_FINANCE,
        'CampaignFinanceSyncService',
        'campaignFinanceSyncService',
      ],
      [DataType.CIVICS, 'CivicsSyncService', 'civicsSyncService'],
      [DataType.COUNTY_THRESHOLDS, 'CountyThresholdSyncService', undefined],
      [DataType.COUNTY_STATISTICS, 'CountyStatisticsSyncService', undefined],
      [DataType.ELECTION_DATES, 'ElectionCalendarSyncService', undefined],
      [DataType.BILLS, 'PromptClientService', undefined],
    ])(
      'a plugin supporting %s without %s gets an error result',
      async (dataType, missing, field) => {
        if (field) Object.assign(service, { [field]: undefined });
        mockPlugin.getSupportedDataTypes.mockReturnValue([dataType]);
        (
          mockPlugin as unknown as { getDataSources: jest.Mock }
        ).getDataSources = jest
          .fn()
          .mockReturnValue([{ dataType, url: 'https://s.example.gov' }]);

        const [result] = await service.syncAll([dataType]);

        expect(result.dataType).toBe(dataType);
        expect(result.errors).toEqual([
          expect.stringContaining(`${missing} is not provided`),
        ]);
      },
    );

    it('names the LLM when only the LLM is missing from bills', async () => {
      Object.assign(service, { promptClient: {}, llm: undefined });
      mockPlugin.getSupportedDataTypes.mockReturnValue([DataType.BILLS]);

      const [result] = await service.syncAll([DataType.BILLS]);

      expect(result.errors).toEqual([
        'Bills sync is not wired: the analysis LLM is not provided',
      ]);
    });

    // mockPlugin (rebuilt per test) has no getDataSources.
    it.each([
      [DataType.COUNTY_THRESHOLDS, { countyThresholds: { sync: jest.fn() } }],
      [DataType.COUNTY_STATISTICS, { countyStatistics: { sync: jest.fn() } }],
      [DataType.BILLS, { promptClient: {}, llm: {} }],
    ])(
      'fails %s for a plugin that cannot list its sources',
      async (dataType, wired) => {
        Object.assign(service, wired);
        mockPlugin.getSupportedDataTypes.mockReturnValue([dataType]);

        const [result] = await service.syncAll([dataType]);

        expect(result.errors).toEqual([
          expect.stringContaining(
            "the region plugin's getDataSources is not provided",
          ),
        ]);
      },
    );

    it('files an unscoped build failure only under the synced types the county declares', async () => {
      withCounty({
        regionId: 'example-county',
        dataSources: [
          { dataType: DataType.MEETINGS, url: 'https://m.example.gov' },
          { dataType: DataType.BOUNDARIES, url: 'https://b.example.gov' },
        ],
      });

      const results = countyResults(
        await service.syncAll(
          undefined,
          undefined,
          undefined,
          SyncDepth.COUNTY,
        ),
      );

      expect(results.map((r) => r.dataType)).toEqual([DataType.MEETINGS]);
    });

    it('keeps the zero result for a region that declares no sources of the type', async () => {
      Object.assign(service, { countyStatistics: { sync: jest.fn() } });
      mockPlugin.getSupportedDataTypes.mockReturnValue([
        DataType.COUNTY_STATISTICS,
      ]);
      (mockPlugin as unknown as { getDataSources: jest.Mock }).getDataSources =
        jest.fn().mockReturnValue([]);

      const [result] = await service.syncAll([DataType.COUNTY_STATISTICS]);

      expect(result).toEqual(
        expect.objectContaining({ itemsProcessed: 0, errors: [] }),
      );
    });
  });

  describe('syncDataType - PROPOSITIONS', () => {
    it('should create new propositions using bulk upsert', async () => {
      mockDb.proposition.findMany.mockResolvedValue([]);

      const result = await service.syncDataType(DataType.PROPOSITIONS);

      expect(result.itemsCreated).toBe(1);
      expect(result.itemsUpdated).toBe(0);
      expect(result.itemsProcessed).toBe(1);
      expect(mockDb.$transaction).toHaveBeenCalled();
    });

    it('should update existing propositions using bulk upsert', async () => {
      mockDb.proposition.findMany.mockResolvedValue([
        { externalId: 'prop-1' } as never,
      ]);

      const result = await service.syncDataType(DataType.PROPOSITIONS);

      expect(result.itemsCreated).toBe(0);
      expect(result.itemsUpdated).toBe(1);
      expect(mockDb.$transaction).toHaveBeenCalled();
    });

    it('should handle empty propositions list', async () => {
      mockPlugin.fetchPropositions.mockResolvedValue([]);

      const result = await service.syncDataType(DataType.PROPOSITIONS);

      expect(result.itemsProcessed).toBe(0);
      expect(result.itemsCreated).toBe(0);
      expect(result.itemsUpdated).toBe(0);
    });
  });

  describe('syncDataType - MEETINGS', () => {
    it('should create new meetings using bulk upsert', async () => {
      mockDb.meeting.findMany.mockResolvedValue([]);

      const result = await service.syncDataType(DataType.MEETINGS);

      expect(result.itemsCreated).toBe(1);
      expect(result.itemsUpdated).toBe(0);
      expect(mockDb.$transaction).toHaveBeenCalled();
    });

    // Stored ids carry the active plugin's name since #1641. This path names
    // no region of its own; before the fix it wrote `meeting-1` again.
    it('should update existing meetings using bulk upsert', async () => {
      mockDb.meeting.findMany.mockResolvedValue([
        { externalId: 'test-provider-meeting-1' } as never,
      ]);

      const result = await service.syncDataType(DataType.MEETINGS);

      expect(result.itemsUpdated).toBe(1);
      expect(result.itemsCreated).toBe(0);
      expect(mockDb.meeting.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { externalId: 'test-provider-meeting-1' },
        }),
      );
      expect(mockDb.$transaction).toHaveBeenCalled();
    });
  });

  describe('sources that cannot be read (#1595)', () => {
    it('reports an unreadable source as an error, not a quiet zero', async () => {
      mockPlugin.fetchMeetings.mockImplementation(async () => {
        reportSourceFailure({
          dataType: 'meetings',
          url: 'https://example.gov/events?token=secret',
          message: 'API error HTTP 403: Forbidden',
        });
        return [];
      });

      const result = await service.syncDataType(DataType.MEETINGS);

      expect(result.itemsProcessed).toBe(0);
      expect(result.errors).toEqual([
        'meetings source https://example.gov/events failed: API error HTTP 403: Forbidden',
      ]);
    });

    it('still persists what the readable sources returned', async () => {
      mockDb.meeting.findMany.mockResolvedValue([]);
      mockPlugin.fetchMeetings.mockImplementation(async () => {
        reportSourceFailure({
          dataType: 'meetings',
          url: 'https://example.gov/senate',
          message: 'HTTP 403: Forbidden',
        });
        return mockMeetings;
      });

      const result = await service.syncDataType(DataType.MEETINGS);

      expect(result.itemsCreated).toBe(1);
      expect(result.errors).toHaveLength(1);
    });

    it("keeps one sync from collecting another sync's failures", async () => {
      mockPlugin.fetchMeetings.mockImplementation(async () => {
        reportSourceFailure({
          dataType: 'meetings',
          url: 'https://example.gov/a',
          message: 'HTTP 403',
        });
        return [];
      });

      await service.syncDataType(DataType.MEETINGS);
      mockPlugin.fetchMeetings.mockResolvedValue([]);
      const second = await service.syncDataType(DataType.MEETINGS);

      expect(second.errors).toEqual([]);
    });
  });

  describe('phase observability', () => {
    let logSpy: jest.SpyInstance;

    beforeEach(() => {
      // The orchestrator constructs its own Logger instance internally —
      // intercept the prototype so each per-phase tracker call gets
      // captured no matter which Logger instance lives in which method.
      logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {
        /* swallow — test asserts via spy, not real stdout */
      });
    });

    afterEach(() => {
      logSpy.mockRestore();
    });

    // Concatenate every captured log call into a single haystack so
    // tests can assert "did phase X complete before phase Y started?"
    // ordering without per-call indexing fragility.
    const logTranscript = (): string =>
      logSpy.mock.calls.map((c) => String(c[0])).join('\n');

    it('emits all 3 propositions phases in order: discover → extract_and_upsert → analysis', async () => {
      mockDb.proposition.findMany.mockResolvedValue([]);

      await service.syncDataType(DataType.PROPOSITIONS);

      const transcript = logTranscript();
      const phase1Start = transcript.indexOf(
        '[PropositionSync] Phase 1/3 (discover) starting',
      );
      const phase1Complete = transcript.indexOf(
        '[PropositionSync] Phase 1/3 (discover) complete',
      );
      const phase2Start = transcript.indexOf(
        '[PropositionSync] Phase 2/3 (extract_and_upsert) starting',
      );
      const phase2Complete = transcript.indexOf(
        '[PropositionSync] Phase 2/3 (extract_and_upsert) complete',
      );
      const phase3Start = transcript.indexOf(
        '[PropositionSync] Phase 3/3 (analysis) starting',
      );

      // Every phase fires.
      expect(phase1Start).toBeGreaterThanOrEqual(0);
      expect(phase1Complete).toBeGreaterThanOrEqual(0);
      expect(phase2Start).toBeGreaterThanOrEqual(0);
      expect(phase2Complete).toBeGreaterThanOrEqual(0);
      expect(phase3Start).toBeGreaterThanOrEqual(0);

      // Phase ordering is strict — no overlap. The campaign-finance
      // blocker that triggered this test was specifically a phase-2
      // start landing before phase-1 complete.
      expect(phase1Complete).toBeGreaterThan(phase1Start);
      expect(phase2Start).toBeGreaterThan(phase1Complete);
      expect(phase2Complete).toBeGreaterThan(phase2Start);
      expect(phase3Start).toBeGreaterThan(phase2Complete);
    });

    it('per-item line distinguishes created vs updated when the row exists', async () => {
      // First call (existence check pre-fetch) → row exists.
      // Second call (upsertByExternalId's own check) → also exists.
      // Both must return the externalId so the orchestrator marks it
      // as 'updated' not 'created'.
      mockDb.proposition.findMany.mockResolvedValue([
        { externalId: 'prop-1' } as never,
      ]);

      await service.syncDataType(DataType.PROPOSITIONS);

      const transcript = logTranscript();
      // The per-item line must report "updated" because the row
      // already existed. Pre-fix this would have logged "queued for
      // upsert" with a fictional 'updated' outcome.
      expect(transcript).toMatch(
        /\[PropositionSync\] Phase 2\/3 \[1\/1\].*: updated/,
      );
      expect(transcript).not.toMatch(
        /\[PropositionSync\] Phase 2\/3 \[1\/1\].*: created/,
      );
    });

    it('per-item line reports created when the row is new', async () => {
      mockDb.proposition.findMany.mockResolvedValue([]); // no existing rows

      await service.syncDataType(DataType.PROPOSITIONS);

      const transcript = logTranscript();
      expect(transcript).toMatch(
        /\[PropositionSync\] Phase 2\/3 \[1\/1\].*: created/,
      );
      expect(transcript).not.toMatch(
        /\[PropositionSync\] Phase 2\/3 \[1\/1\].*: updated/,
      );
    });
  });

  describe('syncDataType - REPRESENTATIVES', () => {
    it('should create new representatives using bulk upsert', async () => {
      mockDb.representative.findMany.mockResolvedValue([]);

      const result = await service.syncDataType(DataType.REPRESENTATIVES);

      expect(result.itemsCreated).toBe(1);
      expect(mockDb.$transaction).toHaveBeenCalled();
    });

    // The rep-sync script's path (#1641): with no region passed, it once
    // wrote `rep-1` under region 'unknown' beside the stored row.
    it('should update existing representatives using bulk upsert', async () => {
      mockDb.representative.findMany.mockResolvedValue([
        { externalId: 'test-provider-rep-1' } as never,
      ]);

      const result = await service.syncDataType(DataType.REPRESENTATIVES);

      expect(result.itemsUpdated).toBe(1);
      expect(result.itemsCreated).toBe(0);
      expect(mockDb.representative.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { externalId: 'test-provider-rep-1' },
          update: expect.objectContaining({ regionId: 'test-provider' }),
        }),
      );
      expect(mockDb.$transaction).toHaveBeenCalled();
    });

    it('refuses to sync when no region plugin is active', async () => {
      mockRegistry.getActiveName.mockReturnValue(undefined);

      await expect(
        service.syncDataType(DataType.REPRESENTATIVES),
      ).rejects.toThrow(/no region plugin is active/);
      expect(mockDb.representative.upsert).not.toHaveBeenCalled();
    });
  });

  describe('bulk upsert performance', () => {
    it('should use only 2 SELECT queries + transaction(s) per sync', async () => {
      mockDb.proposition.findMany.mockResolvedValue([]);

      await service.syncDataType(DataType.PROPOSITIONS);

      // 1st findMany: pre-fetch existing externalIds for the per-item
      // observability log to report accurate created-vs-updated.
      // 2nd findMany: upsertByExternalId's internal existence check.
      // The double query is the cost of accurate per-item observability;
      // each is a bounded single bulk SELECT, no N+1.
      expect(mockDb.proposition.findMany).toHaveBeenCalledTimes(2);
      expect(mockDb.$transaction).toHaveBeenCalledTimes(1);
    });

    it('should handle large datasets (1000+ records) efficiently', async () => {
      const largeDataset: Proposition[] = Array.from(
        { length: 1000 },
        (_, i) => ({
          externalId: `prop-${i}`,
          title: `Proposition ${i}`,
          summary: `Summary for proposition ${i}`,
          fullText: `Full text for proposition ${i}`,
          status: PropositionStatus.PENDING,
          electionDate: new Date('2024-11-05'),
          sourceUrl: `https://example.com/prop-${i}`,
        }),
      );

      mockPlugin.fetchPropositions.mockResolvedValue(largeDataset);
      mockDb.proposition.findMany.mockResolvedValue([]);

      const result = await service.syncDataType(DataType.PROPOSITIONS);

      expect(result.itemsProcessed).toBe(1000);
      expect(result.itemsCreated).toBe(1000);

      // Two findMany at 1000 rows scales identically — no N+1 even at
      // bulk scale. The observability pre-fetch is a single SELECT.
      expect(mockDb.proposition.findMany).toHaveBeenCalledTimes(2);
      // 1000 items / 500 chunk size = 2 batched transactions (#476)
      expect(mockDb.$transaction).toHaveBeenCalledTimes(2);
    });

    it('should correctly identify creates vs updates in mixed batch', async () => {
      const mixedDataset: Proposition[] = Array.from(
        { length: 1000 },
        (_, i) => ({
          externalId: `prop-${i}`,
          title: `Proposition ${i}`,
          summary: `Summary ${i}`,
          fullText: undefined,
          status: PropositionStatus.PENDING,
          electionDate: new Date('2024-11-05'),
          sourceUrl: undefined,
        }),
      );

      mockPlugin.fetchPropositions.mockResolvedValue(mixedDataset);

      mockDb.proposition.findMany.mockResolvedValue(
        Array.from({ length: 500 }, (_, i) => ({
          externalId: `prop-${i}`,
        })) as never,
      );

      const result = await service.syncDataType(DataType.PROPOSITIONS);

      expect(result.itemsProcessed).toBe(1000);
      expect(result.itemsCreated).toBe(500);
      expect(result.itemsUpdated).toBe(500);
    });
  });

  describe('upsertByExternalId helper (via syncDataType)', () => {
    it('invalidates cache after upsert', async () => {
      mockCache.keys.mockResolvedValue([
        'propositions:all',
        'propositions:page-1',
        'other:key',
      ]);
      mockDb.proposition.findMany.mockResolvedValue([]);

      await service.syncDataType(DataType.PROPOSITIONS);

      expect(mockCache.keys).toHaveBeenCalled();
      expect(mockCache.delete).toHaveBeenCalledTimes(2);
      expect(mockCache.delete).toHaveBeenCalledWith('propositions:all');
      expect(mockCache.delete).toHaveBeenCalledWith('propositions:page-1');
      expect(mockCache.delete).not.toHaveBeenCalledWith('other:key');
    });

    it('skips upsert and cache invalidation when provider returns no items', async () => {
      mockPlugin.fetchPropositions.mockResolvedValue([]);

      await service.syncDataType(DataType.PROPOSITIONS);

      expect(mockDb.proposition.findMany).not.toHaveBeenCalled();
      expect(mockDb.$transaction).not.toHaveBeenCalled();
      expect(mockCache.keys).not.toHaveBeenCalled();
    });

    it('falls through to syncMeetingMinutes when meetings list is empty', async () => {
      mockPlugin.fetchMeetings.mockResolvedValue([]);
      const result = await service.syncDataType(DataType.MEETINGS);

      expect(mockDb.meeting.findMany).not.toHaveBeenCalled();
      expect(mockDb.$transaction).not.toHaveBeenCalled();
      expect(result.itemsProcessed).toBe(0);
    });

    it('sums meeting + minutes counts when both are non-empty', async () => {
      mockDb.meeting.findMany.mockResolvedValue([]);
      const result = await service.syncDataType(DataType.MEETINGS);

      expect(result.itemsCreated).toBe(1);
      expect(result.itemsProcessed).toBe(1);
    });
  });

  describe('extractBillStatusFields — status-only re-check parser (#689)', () => {
    // Synthetic snippet mirroring leginfo billStatusClient.xhtml structure:
    // <span id="lastAction">M/D/YY</span> + first action-history row.
    const sampleHtml = `
      <div>
        <span id="lastAction" class="statusLabel">10/09/25</span>
      </div>
      <table>
        <tbody>
          <tr>
            <td scope="row">10/09/25</td>
            <td>Chaptered by Secretary of State - Chapter 472, Statutes of 2025.</td>
          </tr>
          <tr>
            <td scope="row">10/09/25</td>
            <td>Approved by the Governor.</td>
          </tr>
        </tbody>
      </table>
    `;

    it('extracts lastAction (first history row) + lastActionDate (M/D/YY → UTC)', () => {
      const result = (
        service as unknown as {
          extractBillStatusFields: (h: string) => {
            lastAction: string | null;
            lastActionDate: Date | null;
          };
        }
      ).extractBillStatusFields(sampleHtml);
      expect(result.lastAction).toBe(
        'Chaptered by Secretary of State - Chapter 472, Statutes of 2025.',
      );
      expect(result.lastActionDate?.toISOString()).toBe(
        '2025-10-09T00:00:00.000Z',
      );
    });

    it('returns nulls when the page structure does not match (caller falls through to LLM)', () => {
      const result = (
        service as unknown as {
          extractBillStatusFields: (h: string) => {
            lastAction: string | null;
            lastActionDate: Date | null;
          };
        }
      ).extractBillStatusFields(
        '<html><body>nothing useful here</body></html>',
      );
      expect(result.lastAction).toBeNull();
      expect(result.lastActionDate).toBeNull();
    });
  });

  describe('tryStatusOnlyRecheck — status-only re-check (#819 / #689)', () => {
    // Sample real-leginfo-shaped HTML; the parser path is covered by the
    // extractBillStatusFields tests above. These tests focus on the gate
    // logic: when to fetch, when to skip the LLM, when forceStatusRecheck
    // bypasses, when to clear the flag.
    //
    // Post-#819: the cheap parse fires for every bill with a prior row,
    // not just journal-flagged ones (`needsStatusRecheck=true`). The flag
    // is no longer load-bearing for skip eligibility; it remains as
    // documentation that the journal linker cited the bill. The
    // `forceStatusRecheck` parameter's meaning flipped from "force the
    // cheap parse to fire" to "bypass the cheap parse, force LLM
    // re-extraction" — see the method docstring for context.
    const matchingHtml = `
      <span id="lastAction" class="statusLabel">10/09/25</span>
      <table><tbody>
        <tr><td scope="row">10/09/25</td><td>Chaptered by Secretary of State - Chapter 472, Statutes of 2025.</td></tr>
      </tbody></table>
    `;

    type Recheck = (
      url: string,
      force: boolean,
      existing:
        | {
            id: string;
            externalId: string;
            sourcePublishedAt: Date | null;
            lastAction: string | null;
            lastActionDate: Date | null;
            needsStatusRecheck: boolean;
          }
        | undefined,
    ) => Promise<'unchanged' | 'fall-through'>;
    const callRecheck = (svc: RegionSyncService) =>
      (
        svc as unknown as { tryStatusOnlyRecheck: Recheck }
      ).tryStatusOnlyRecheck.bind(svc);

    const mkExisting = (
      overrides: Partial<{
        lastAction: string | null;
        lastActionDate: Date | null;
        needsStatusRecheck: boolean;
      }> = {},
    ) => ({
      id: 'bill-uuid',
      externalId: '202520260AB1',
      sourcePublishedAt: null,
      lastAction:
        'Chaptered by Secretary of State - Chapter 472, Statutes of 2025.',
      lastActionDate: new Date(Date.UTC(2025, 9, 9)),
      needsStatusRecheck: false,
      ...overrides,
    });

    let fetchSpy: jest.SpyInstance;
    let updateMock: jest.Mock;

    beforeEach(() => {
      fetchSpy = jest
        .spyOn(
          service as unknown as {
            fetchUrlText: (u: string) => Promise<string>;
          },
          'fetchUrlText',
        )
        .mockResolvedValue(matchingHtml);
      // The 'unchanged' path clears the flag; spec'd by default to avoid
      // touching the real `db` instance from the surrounding suite.
      updateMock = jest.fn().mockResolvedValue({});
      (service as unknown as { db: { bill: { update: jest.Mock } } }).db = {
        bill: { update: updateMock },
      };
    });

    afterEach(() => fetchSpy.mockRestore());

    it('returns "fall-through" when bill is not in the DB map (brand-new bill, full extract)', async () => {
      const recheck = callRecheck(service);
      const result = await recheck(
        'https://x/billStatusClient.xhtml?bill_id=AB1',
        false,
        undefined,
      );
      expect(result).toBe('fall-through');
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    // ─── New: the unflagged-path coverage that closes the silent-drift gap ──

    it('fires for an unflagged bill (#819) — needsStatusRecheck=false + unchanged page → "unchanged" (no LLM)', async () => {
      // The core gap-closing case. Pre-#819 this returned "no-recheck-needed"
      // and the bill fell through to Mechanism B (sourcePublishedAt check),
      // which silently missed status-only changes that didn't republish
      // the bill text. Now the cheap parse runs for every bill with a
      // prior row regardless of the flag.
      const recheck = callRecheck(service);
      const result = await recheck(
        'https://x/x.xhtml',
        false,
        mkExisting({ needsStatusRecheck: false }),
      );
      expect(result).toBe('unchanged');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      // The clear-the-flag write still fires even on an already-false flag
      // (idempotent; documents that the bill was checked this sync).
      expect(updateMock).toHaveBeenCalledWith({
        where: { id: 'bill-uuid' },
        data: { needsStatusRecheck: false },
      });
    });

    it('fires for an unflagged bill (#819) — needsStatusRecheck=false + changed lastActionDate → "fall-through" (LLM)', async () => {
      const recheck = callRecheck(service);
      const result = await recheck(
        'https://x/x.xhtml',
        false,
        mkExisting({
          needsStatusRecheck: false,
          lastActionDate: new Date(Date.UTC(2024, 0, 1)),
        }),
      );
      expect(result).toBe('fall-through');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it('fires for an unflagged bill (#819) — needsStatusRecheck=false + changed lastAction text → "fall-through" (LLM)', async () => {
      const recheck = callRecheck(service);
      const result = await recheck(
        'https://x/x.xhtml',
        false,
        mkExisting({
          needsStatusRecheck: false,
          lastAction: 'Some different action text',
        }),
      );
      expect(result).toBe('fall-through');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    // ─── forceStatusRecheck semantics — flipped vs pre-#819 ─────────────────

    it('forceStatusRecheck=true bypasses the cheap parse (does NOT fetch)', async () => {
      // Operator override — "I don't trust DB state, force the LLM."
      // Pre-#819 this forced the cheap parse to fire; post-#819 it skips
      // the cheap parse entirely so the caller goes straight to the full
      // extract path.
      const recheck = callRecheck(service);
      const result = await recheck('https://x/x.xhtml', true, mkExisting());
      expect(result).toBe('fall-through');
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('forceStatusRecheck=true bypasses even when needsStatusRecheck=true', async () => {
      const recheck = callRecheck(service);
      const result = await recheck(
        'https://x/x.xhtml',
        true,
        mkExisting({ needsStatusRecheck: true }),
      );
      expect(result).toBe('fall-through');
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    // ─── Existing-coverage retained ────────────────────────────────────────

    it('returns "fall-through" when fetch throws (defensive — defer to LLM)', async () => {
      fetchSpy.mockRejectedValueOnce(new Error('503'));
      const recheck = callRecheck(service);
      const result = await recheck('https://x/x.xhtml', false, mkExisting());
      expect(result).toBe('fall-through');
    });

    it('returns "fall-through" when the regex cannot parse the page (markup drift)', async () => {
      fetchSpy.mockResolvedValueOnce(
        '<html><body>no useful markup</body></html>',
      );
      const recheck = callRecheck(service);
      const result = await recheck('https://x/x.xhtml', false, mkExisting());
      expect(result).toBe('fall-through');
    });

    it('clears the needsStatusRecheck flag when the page matches and the flag was true', async () => {
      const recheck = callRecheck(service);
      const result = await recheck(
        'https://x/x.xhtml',
        false,
        mkExisting({ needsStatusRecheck: true }),
      );
      expect(result).toBe('unchanged');
      expect(updateMock).toHaveBeenCalledWith({
        where: { id: 'bill-uuid' },
        data: { needsStatusRecheck: false },
      });
    });

    it('returns "fall-through" when lastAction text differs from stored', async () => {
      const recheck = callRecheck(service);
      const result = await recheck(
        'https://x/x.xhtml',
        false,
        mkExisting({ lastAction: 'Different action' }),
      );
      expect(result).toBe('fall-through');
    });

    it('returns "fall-through" when lastActionDate differs from stored', async () => {
      const recheck = callRecheck(service);
      const result = await recheck(
        'https://x/x.xhtml',
        false,
        mkExisting({ lastActionDate: new Date(Date.UTC(2024, 0, 1)) }),
      );
      expect(result).toBe('fall-through');
    });

    it('returns "fall-through" when stored lastActionDate is null (treated as changed)', async () => {
      const recheck = callRecheck(service);
      const result = await recheck(
        'https://x/x.xhtml',
        false,
        mkExisting({ lastActionDate: null }),
      );
      expect(result).toBe('fall-through');
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // Bill-status-summary merge (#823) — validateStageId / writeStatusSummary
  // / parseStatusSummaryResponse / enrichBillSummaries taxonomy guard
  //
  // These cover the runtime alignment guard between the LLM-classified stage
  // and the region's civics_blocks taxonomy. The LLM has been told to pick
  // an id from the supplied list, but a hardened guard is the only thing
  // standing between prompt drift and a bad stage id landing in the DB.
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * F2 — the bills prune deleted bills it should have kept
   * (`docs/plans/F2-bill-prune-scope.md`). Deletion cascades to votes,
   * co-authors and committee assignments, so most cases here are about a row
   * that must SURVIVE.
   */
  describe('pruneStaleBills — scope and guard (F2)', () => {
    type Discovery = { externalIds: Set<string>; incompleteReason?: string };
    type Prune = (
      regionId: string,
      discovery: Discovery,
      maxBills?: number,
    ) => Promise<void>;
    let metrics: { increment: jest.Mock; observe: jest.Mock };

    beforeEach(() => {
      metrics = { increment: jest.fn(), observe: jest.fn() };
      (service as unknown as { metrics: unknown }).metrics = metrics;
    });

    const prune = (
      discovered: string[],
      opts: { maxBills?: number; incompleteReason?: string } = {},
    ) =>
      (service as unknown as { pruneStaleBills: Prune }).pruneStaleBills(
        'california',
        {
          externalIds: new Set(discovered),
          incompleteReason: opts.incompleteReason,
        },
        opts.maxBills,
      );

    type Row = { externalId: string; sessionYear: string; regionId: string };
    type Where = {
      regionId: string;
      externalId?: { in?: string[]; notIn?: string[] };
      sessionYear?: { in: string[] };
      id?: { in: string[] };
    };

    /**
     * A stored corpus, answering the prune's queries the way Postgres
     * would — `regionId`, id and session filters all applied. Filtering
     * here, rather than returning canned rows per call, is what lets a test
     * fail when the prune stops passing one of them.
     */
    const corpus = (bills: Row[]) => {
      const rows = bills.map((b) => ({
        ...b,
        id: `uuid-${b.regionId}-${b.externalId}`,
        billNumber: b.externalId,
      }));
      const match = (w: Where) =>
        rows.filter(
          (r) =>
            r.regionId === w.regionId &&
            (!w.externalId?.in || w.externalId.in.includes(r.externalId)) &&
            (!w.externalId?.notIn ||
              !w.externalId.notIn.includes(r.externalId)) &&
            (!w.sessionYear || w.sessionYear.in.includes(r.sessionYear)),
        );
      mockDb.bill.groupBy.mockImplementation((async (args: {
        where: Where;
      }) => {
        const counts = new Map<string, number>();
        for (const r of match(args.where)) {
          counts.set(r.sessionYear, (counts.get(r.sessionYear) ?? 0) + 1);
        }
        return [...counts].map(([sessionYear, n]) => ({
          sessionYear,
          _count: { _all: n },
        }));
      }) as never);
      mockDb.bill.findMany.mockImplementation((async (args: { where: Where }) =>
        match(args.where)) as never);
      mockDb.bill.deleteMany.mockImplementation((async (args: {
        where: Where;
      }) => ({ count: args.where.id!.in.length })) as never);
    };

    const deletedIds = (): string[] =>
      mockDb.bill.deleteMany.mock.calls.flatMap(
        (c) => (c[0] as { where: { id: { in: string[] } } }).where.id.in,
      );

    /** `n` California bills of one session, ids `<prefix>1..n`. */
    const session = (
      prefix: string,
      sessionYear: string,
      n: number,
      regionId = 'california',
    ): Row[] =>
      Array.from({ length: n }, (_, i) => ({
        externalId: `${prefix}${i + 1}`,
        sessionYear,
        regionId,
      }));
    const ids = (rows: Row[]) => rows.map((r) => r.externalId);

    const deletedCount = () =>
      metrics.increment.mock.calls.filter(
        (c) => c[0] === 'pipeline_rows_deleted_total',
      );

    it('deletes exactly the undiscovered bills of the session it covered', async () => {
      const bills = session('2025AB', '2025-2026', 100);
      corpus(bills);

      await prune(ids(bills.slice(0, 98)));

      expect(deletedIds().sort()).toEqual([
        'uuid-california-2025AB100',
        'uuid-california-2025AB99',
      ]);
    });

    it('counts the deleted rows, from the prune itself', async () => {
      const bills = session('2025AB', '2025-2026', 100);
      corpus(bills);

      await prune(ids(bills.slice(0, 98)));

      expect(deletedCount()).toEqual([
        ['pipeline_rows_deleted_total', 2, { data_type: 'bills' }],
      ]);
    });

    it("never touches another region's bills in the same session", async () => {
      const ca = session('2025AB', '2025-2026', 100);
      corpus([...ca, ...session('SON', '2025-2026', 5, 'sonoma')]);

      await prune(ids(ca));

      expect(mockDb.bill.deleteMany).not.toHaveBeenCalled();
    });

    it('keeps the previous session after a session flip, even with a stray id', async () => {
      // The December failure: the source moves to 2027-28 and every 2025-26
      // bill — chaptered laws included — is "not seen in this sync". One
      // cross-session link (or an LLM-mislabelled sessionYear) used to be
      // enough to put the whole old session in scope.
      //
      // The old session is UNDER the guard's floor of 10, so only the
      // coverage rule can save it: a version of this test with 500 old
      // bills passed with the session filter removed.
      const old = session('2025AB', '2025-2026', 8);
      const next = session('2027AB', '2027-2028', 40);
      corpus([...old, ...next]);

      await prune([...ids(next), old[0].externalId]);

      expect(mockDb.bill.deleteMany).not.toHaveBeenCalled();
    });

    it('refuses a prune over the guard, deletes nothing, and says so once', async () => {
      // A broken discovery pass: one of two sources returned no links.
      // 2% of 1,000 is 20; this would delete 400.
      const bills = session('2025AB', '2025-2026', 1000);
      corpus(bills);
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => {});
      try {
        await prune(ids(bills.slice(0, 600)));

        expect(mockDb.bill.deleteMany).not.toHaveBeenCalled();
        expect(deletedCount()).toEqual([]);
        const refusals = error.mock.calls.filter((c) =>
          String(c[0]).includes('REFUSED'),
        );
        expect(refusals).toHaveLength(1);
        // The dashboard signal: ONE skipped item, not one per kept bill.
        expect(
          metrics.increment.mock.calls.filter(
            (c) =>
              c[0] === 'pipeline_items_total' &&
              (c[2] as { reason?: string }).reason === 'deletion-guard',
          ),
        ).toEqual([
          [
            'pipeline_items_total',
            1,
            {
              data_type: 'bills',
              phase: 'prune_stale',
              outcome: 'skipped',
              reason: 'deletion-guard',
            },
          ],
        ]);
      } finally {
        error.mockRestore();
      }
    });

    it('deletes at exactly the limit and refuses one past it', async () => {
      // 600 in scope → limit max(12, 10) = 12.
      const bills = session('2025AB', '2025-2026', 600);
      corpus(bills);
      await prune(ids(bills.slice(0, 588)));
      expect(deletedIds()).toHaveLength(12);

      mockDb.bill.deleteMany.mockClear();
      corpus(bills);
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => {});
      try {
        await prune(ids(bills.slice(0, 587)));
        expect(mockDb.bill.deleteMany).not.toHaveBeenCalled();
      } finally {
        error.mockRestore();
      }
    });

    it('prunes nothing when no discovered bill is stored', async () => {
      // Every new bill failed, so no session is known to be covered.
      corpus(session('2025AB', '2025-2026', 50));

      await prune(['2027AB1', '2027AB2']);

      expect(mockDb.bill.deleteMany).not.toHaveBeenCalled();
    });

    it('prunes nothing when discovery was incomplete', async () => {
      // A source that returned nothing still owns its stored bills; under
      // the guard they would otherwise be deleted quietly.
      const bills = session('2025AB', '2025-2026', 100);
      corpus(bills);

      await prune(ids(bills.slice(0, 95)), {
        incompleteReason: 'source-returned-nothing',
      });

      expect(mockDb.bill.groupBy).not.toHaveBeenCalled();
      expect(mockDb.bill.deleteMany).not.toHaveBeenCalled();
      // The skip reaches the dashboard and `SyncPruneDisabled`, not only a
      // log line — a source that always returns nothing must be visible.
      expect(metrics.increment).toHaveBeenCalledWith(
        'pipeline_items_total',
        1,
        expect.objectContaining({
          phase: 'prune_stale',
          outcome: 'skipped',
          reason: 'source-returned-nothing',
        }),
      );
    });

    it('keeps a small session that strays reach, beside a covered one', async () => {
      // Half of a four-bill special session discovered: coverage 50%, but
      // two sightings are not evidence the other two were delisted.
      const regular = session('2025AB', '2025-2026', 100);
      const special = session('2025X', '2025-2026-x1', 4);
      corpus([...regular, ...special]);

      await prune([...ids(regular), ...ids(special.slice(0, 2))]);

      expect(mockDb.bill.deleteMany).not.toHaveBeenCalled();
    });

    it('prunes the covered session and leaves a half-seen one alone', async () => {
      const a = session('2025AB', '2025-2026', 100);
      const b = session('2023AB', '2023-2024', 100);
      corpus([...a, ...b]);
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => {});
      try {
        await prune([...ids(a.slice(0, 98)), ...ids(b.slice(0, 49))]);

        expect(deletedIds().sort()).toEqual([
          'uuid-california-2025AB100',
          'uuid-california-2025AB99',
        ]);
        expect(
          warn.mock.calls.some((c) =>
            String(c[0]).includes('session 2023-2024 not pruned'),
          ),
        ).toBe(true);
      } finally {
        warn.mockRestore();
      }
    });

    it('still skips when maxBills is set', async () => {
      corpus(session('2025AB', '2025-2026', 50));

      await prune(['2025AB1'], { maxBills: 5 });

      expect(mockDb.bill.groupBy).not.toHaveBeenCalled();
      expect(mockDb.bill.deleteMany).not.toHaveBeenCalled();
    });

    describe('billPruneLimit', () => {
      it('is 2% of a large corpus', () => {
        expect(billPruneLimit(5019)).toBe(100);
      });

      it('never falls below 10, so a small region can still prune', () => {
        expect(billPruneLimit(60)).toBe(10);
        expect(billPruneLimit(0)).toBe(10);
      });
    });

    describe('isSessionCovered', () => {
      it('covers a session the sync saw at least half of', () => {
        expect(isSessionCovered(50, 100)).toBe(true);
        expect(isSessionCovered(5019, 5019)).toBe(true);
      });

      it('never covers a session from fewer than 10 sightings', () => {
        // Two stray links into a four-bill special session are "half" of
        // it; without the minimum the other two would be deleted.
        expect(isSessionCovered(2, 4)).toBe(false);
        expect(isSessionCovered(9, 9)).toBe(false);
        expect(isSessionCovered(10, 12)).toBe(true);
      });

      it('does not cover a session reached by a stray id', () => {
        expect(isSessionCovered(1, 5019)).toBe(false);
        expect(isSessionCovered(49, 100)).toBe(false);
      });

      it('does not cover a session with no stored bills', () => {
        expect(isSessionCovered(0, 0)).toBe(false);
      });
    });
  });

  describe('page fetches go through the per-host rate limiter (S1)', () => {
    const okHtml = () =>
      ({
        ok: true,
        status: 200,
        headers: { get: () => 'text/html' },
        text: async () => '<html></html>',
        arrayBuffer: async () =>
          new TextEncoder().encode('<html></html>').buffer,
      }) as unknown as Response;

    const withLimiter = async (
      run: (svc: RegionSyncService) => Promise<unknown>,
    ) => {
      const realFetch = global.fetch;
      global.fetch = jest.fn().mockResolvedValue(okHtml());
      const limiter = {
        acquire: jest.fn().mockResolvedValue(undefined),
        setPolicies: jest.fn(),
      };
      try {
        const module = await Test.createTestingModule({
          providers: [
            { provide: REGION_CACHE, useValue: mockCache },
            RegionCacheService,
            {
              provide: PluginLoaderService,
              useValue: { loadPlugin: jest.fn(), buildPlugin: jest.fn() },
            },
            { provide: PluginRegistryService, useValue: mockRegistry },
            { provide: DbService, useValue: mockDb },
            { provide: HOST_RATE_LIMITER, useValue: limiter },
            RegionSyncService,
            PropositionsSyncService,
            MeetingsSyncService,
            RepresentativesSyncService,
            CampaignFinanceSyncService,
            CivicsSyncService,
            RegionPluginService,
          ],
        }).compile();
        await run(module.get(RegionSyncService));
        return limiter;
      } finally {
        global.fetch = realFetch;
      }
    };

    it('waits on the injected limiter for a bills page', async () => {
      // Was a per-process HostThrottle: N processes, N× the rate leginfo saw.
      const url =
        'https://leginfo.legislature.ca.gov/faces/billStatusClient.xhtml?bill_id=X';
      const limiter = await withLimiter((svc) =>
        (
          svc as unknown as { fetchUrlText: (u: string) => Promise<string> }
        ).fetchUrlText(url),
      );
      expect(limiter.acquire).toHaveBeenCalledWith(url);
    });

    it('waits on it for every civics crawl fetch too — the network lane runs several at once', async () => {
      // The crawl fetches bytes now (fetched once, reused by the page pass);
      // concurrency is only safe because each fetch still takes a token.
      const seed = 'https://www.assembly.ca.gov/resources/legislative-process';
      const limiter = await withLimiter((svc) =>
        (
          svc as unknown as {
            crawlCivicsUrls: (
              ds: { url: string; crawlDepth: number },
              hosts: Set<string>,
            ) => Promise<unknown>;
          }
        ).crawlCivicsUrls(
          { url: seed, crawlDepth: 1 },
          new Set(['www.assembly.ca.gov']),
        ),
      );
      expect(limiter.acquire).toHaveBeenCalledWith(seed);
    });
  });

  describe('prune alert series exist from boot (F2)', () => {
    it('creates every alerted prune series at zero on construction', async () => {
      // prom-client exports a labelled counter only after its first
      // increment, and increase() cannot see a series born above zero — so
      // the first refusal after a restart would never alert.
      const metrics = { increment: jest.fn(), observe: jest.fn() };
      const module = await Test.createTestingModule({
        providers: [
          { provide: REGION_CACHE, useValue: mockCache },
          RegionCacheService,
          {
            provide: PluginLoaderService,
            useValue: { loadPlugin: jest.fn(), buildPlugin: jest.fn() },
          },
          { provide: PluginRegistryService, useValue: mockRegistry },
          { provide: DbService, useValue: mockDb },
          { provide: METRICS_OBSERVER, useValue: metrics },
          RegionSyncService,
          PropositionsSyncService,
          MeetingsSyncService,
          RepresentativesSyncService,
          CampaignFinanceSyncService,
          CivicsSyncService,
          RegionPluginService,
        ],
      }).compile();
      module.get(RegionSyncService);

      const zeroed = metrics.increment.mock.calls.filter((c) => c[1] === 0);
      expect(zeroed).toContainEqual([
        'pipeline_rows_deleted_total',
        0,
        { data_type: 'bills' },
      ]);
      for (const reason of [
        'deletion-guard',
        'source-returned-nothing',
        'unidentified-status-urls',
        'no-covered-sessions',
      ]) {
        expect(zeroed).toContainEqual([
          'pipeline_items_total',
          0,
          {
            data_type: 'bills',
            phase: 'prune_stale',
            outcome: 'skipped',
            reason,
          },
        ]);
      }
    });
  });

  describe('safeBillIdFromUrl', () => {
    const parse = (url: string) =>
      (
        service as unknown as {
          safeBillIdFromUrl: (u: string) => string | undefined;
        }
      ).safeBillIdFromUrl(url);

    it('warns on a malformed URL and stays quiet on one without bill_id', () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => {});
      try {
        expect(parse('not a url')).toBeUndefined();
        expect(warn).toHaveBeenCalledTimes(1);

        expect(
          parse('https://leginfo.legislature.ca.gov/faces/x.xhtml'),
        ).toBeUndefined();
        expect(
          parse('https://leginfo.legislature.ca.gov/faces/x.xhtml?bill_id=AB1'),
        ).toBe('AB1');
        expect(warn).toHaveBeenCalledTimes(1);
      } finally {
        warn.mockRestore();
      }
    });
  });

  /** Stubs a private method of `target` to resolve to `value`. */
  const stubResolved = (target: object) => (name: string, value: unknown) =>
    jest
      .spyOn(target as never, name as never)
      .mockResolvedValue(value as never);

  describe('syncBills — discovery reaches the prune (F2), flags are refreshed (F4)', () => {
    it('hands the prune every discovered id, even when every bill failed', async () => {
      const STATUS =
        'https://leginfo.legislature.ca.gov/faces/billStatusClient.xhtml?bill_id=';
      const internals = service as unknown as Record<string, unknown> & {
        syncBills: (
          maxBills: number | undefined,
          plugin: unknown,
        ) => Promise<unknown>;
      };
      internals.promptClient = {};
      internals.llm = {};
      const stub = stubResolved(internals);
      stub('buildRepNameIndex', new Map());
      stub('buildCommitteeNameIndex', new Map());
      stub('buildStagePatterns', []);
      stub('loadBillSkipMetadata', new Map());
      stub('discoverBillUrls', {
        statusUrls: [`${STATUS}AB1`, `${STATUS}AB2`],
        votesUrls: [],
      });
      // Every bill's page fails in phase 2 — the old bug's trigger.
      jest
        .spyOn(internals as never, 'processOneBillUrl' as never)
        .mockImplementation((async (
          _url: string,
          ctx: { tracker: { item: (a: unknown) => void } },
        ) =>
          ctx.tracker.item({
            name: null,
            externalId: null,
            outcomeLabel: 'failed',
            outcome: 'error',
          })) as never);
      stub('runVotesPhase', { updated: 0 });
      const prune = stub('pruneStaleBills', undefined);
      const refresh = stub('refreshLifecycleFlags', undefined);
      stub('buildLifecycleStageInputs', null);
      stub('enrichBillSummaries', undefined);

      await internals.syncBills(undefined, {
        getDataSources: () => [
          { url: 'https://leginfo.legislature.ca.gov/', dataType: 'bills' },
        ],
      });

      expect(prune).toHaveBeenCalledTimes(1);
      const [, discovery] = prune.mock.calls[0] as unknown as [
        string,
        { externalIds: Set<string> },
      ];
      expect(discovery.externalIds).toEqual(new Set(['AB1', 'AB2']));
      // F4: every bills sync re-derives lifecycle flags against today, so a
      // closed session's bills die even though nothing re-extracts them.
      expect(refresh).toHaveBeenCalledTimes(1);
    });
  });

  describe('syncBills — from an export (bills-phase-b.md, D9)', () => {
    type Internals = Record<string, unknown> & {
      syncBills: (
        maxBills: number | undefined,
        plugin: unknown,
      ) => Promise<unknown>;
    };
    const exportPlugin = {
      getName: () => 'california',
      getDataSources: () => [
        {
          url: 'https://example.test/',
          dataType: 'bills',
          sourceType: 'bulk_download',
        },
      ],
    };

    /** The export path with its phases stubbed; `deriveFailed` as given. */
    const exportSync = (deriveFailed = 0) => {
      const internals = service as unknown as Internals;
      internals.promptClient = {};
      internals.llm = {};
      internals.billsPubinfoSync = {
        sync: jest.fn().mockResolvedValue({
          processed: 0,
          created: 0,
          updated: 0,
          skipped: 0,
          derived: 3,
          deriveFailed,
        }),
      };
      const stub = stubResolved(internals);
      stub('buildStagePatterns', []);
      stub('buildLifecycleStageInputs', null);
      return {
        run: (maxBills?: number) => internals.syncBills(maxBills, exportPlugin),
        refresh: stub('refreshLifecycleFlags', undefined),
        enrich: stub('enrichBillSummaries', undefined),
      };
    };

    const summaryCapFor = async (maxBills: number | undefined) => {
      const sync = exportSync();
      await sync.run(maxBills);
      return (sync.enrich.mock.calls[0] as unknown[])[3];
    };

    it('caps the summaries by maxBills, as the page path caps bills', async () => {
      expect(await summaryCapFor(5)).toBe(5);
    });

    it('summarizes at most the per-sync cap otherwise', async () => {
      expect(await summaryCapFor(undefined)).toBe(200);
      expect(await summaryCapFor(10_000)).toBe(200);
    });

    // The page path needs the prompt client and LLM to read bills; the export
    // does not, so it imports without them and only the summaries wait (#1646).
    it('imports from the export without a prompt client or LLM, skipping summaries', async () => {
      const sync = exportSync();
      const internals = service as unknown as Internals;
      internals.promptClient = undefined;
      internals.llm = undefined;

      await expect(sync.run()).resolves.toEqual(
        expect.objectContaining({ derived: 3, deriveFailed: 0 }),
      );
      expect(sync.refresh).toHaveBeenCalled();
      expect(sync.enrich).not.toHaveBeenCalled();
    });

    it('fails, rather than reporting an empty sync, when the export service is not bound', async () => {
      const internals = service as unknown as Internals;
      internals.billsPubinfoSync = undefined;

      await expect(
        internals.syncBills(undefined, exportPlugin),
      ).rejects.toThrow('BillsPubinfoSyncService is not registered');
    });

    it('still refreshes and summarizes when a bill failed to derive, then fails', async () => {
      const sync = exportSync(1);

      await expect(sync.run()).rejects.toThrow('1 bills failed to derive');

      expect(sync.refresh).toHaveBeenCalledTimes(1);
      expect(sync.enrich).toHaveBeenCalledTimes(1);
    });
  });

  describe('discoverAllBillUrls — what the prune may trust (F2)', () => {
    type Urls = { statusUrls: string[]; votesUrls: string[] };
    const STATUS =
      'https://leginfo.legislature.ca.gov/faces/billStatusClient.xhtml?bill_id=';
    const VOTES =
      'https://leginfo.legislature.ca.gov/faces/billVotesClient.xhtml?bill_id=';

    const discover = async (perSource: Urls[]) => {
      const internals = service as unknown as {
        discoverBillUrls: () => Promise<Urls>;
        discoverAllBillUrls: (
          regionId: string,
          sources: unknown[],
          hosts: Set<string>,
        ) => Promise<{ externalIds: Set<string>; incompleteReason?: string }>;
      };
      const spy = jest.spyOn(internals, 'discoverBillUrls');
      for (const urls of perSource) spy.mockResolvedValueOnce(urls);
      return internals.discoverAllBillUrls(
        'california',
        perSource.map((_, i) => ({ url: `https://source-${i}` })),
        new Set(),
      );
    };

    it('counts ids from status AND votes URLs as discovered', async () => {
      // Discovery, not processing, decides what was seen — so a bill whose
      // page fails in phase 2 is still kept.
      const result = await discover([
        { statusUrls: [`${STATUS}AB1`], votesUrls: [`${VOTES}AB2`] },
      ]);

      expect(result.externalIds).toEqual(new Set(['AB1', 'AB2']));
      expect(result.incompleteReason).toBeUndefined();
    });

    it('marks discovery incomplete when a source returns nothing', async () => {
      const result = await discover([
        { statusUrls: [`${STATUS}AB1`], votesUrls: [] },
        { statusUrls: [], votesUrls: [] },
      ]);

      expect(result.incompleteReason).toBe('source-returned-nothing');
    });

    it('marks discovery incomplete when a status URL has no bill id', async () => {
      // Extraction stores that bill under a page-derived id this set can
      // never contain, so it would be pruned on the next run.
      const result = await discover([
        {
          statusUrls: [
            `${STATUS}AB1`,
            'https://leginfo.legislature.ca.gov/faces/billStatusClient.xhtml',
          ],
          votesUrls: [],
        },
      ]);

      expect(result.incompleteReason).toBe('unidentified-status-urls');
    });
  });

  describe('backfillBillStageIds — conflicts and failures (F4)', () => {
    const run = () =>
      (
        service as unknown as {
          backfillBillStageIds: (
            regionId: string,
            patterns: { stageId: string; regex: RegExp }[],
          ) => Promise<void>;
        }
      ).backfillBillStageIds('california', [
        { stageId: 'failed-passage', regex: /failed passage/i },
      ]);
    const row = (id: string) => ({
      id,
      billNumber: id,
      externalId: id,
      status: 'Active Bill - Failed Passage',
      currentStageId: null,
      sessionYear: '2025-2026',
      lastAction: null,
      lastActionDate: null,
    });

    it('skips a bill that changed after the read instead of re-applying a stale stage', async () => {
      // Its stage came from the status we read; a fresher status may imply
      // another, so the retry must not overwrite it.
      mockDb.bill.findMany.mockResolvedValue([row('b1')] as never);
      mockDb.bill.update.mockRejectedValueOnce({ code: 'P2025' });

      await run();

      expect(mockDb.bill.update).toHaveBeenCalledTimes(1);
      expect(mockDb.bill.findUnique).not.toHaveBeenCalled();
    });

    it('carries on past a bill whose write fails, rather than aborting the sync', async () => {
      mockDb.bill.findMany.mockResolvedValue([row('b1'), row('b2')] as never);
      mockDb.bill.update
        .mockRejectedValueOnce(new Error('connection reset'))
        .mockResolvedValueOnce({} as never);
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => {});
      try {
        await expect(run()).resolves.toBeUndefined();
        expect(mockDb.bill.update).toHaveBeenCalledTimes(2);
      } finally {
        warn.mockRestore();
      }
    });
  });

  describe('backfillBillStageIds — flags follow the stage (F4)', () => {
    it('recomputes isDead / isActive for each bill it stages', async () => {
      // One updateMany per stage used to set currentStageId and nothing
      // else, so a bill backfilled to a dead stage stayed isActive.
      mockDb.bill.findMany.mockResolvedValue([
        {
          id: 'bill-uuid',
          billNumber: 'AB 7',
          externalId: '202520260AB7',
          status: 'Active Bill - Failed Passage',
          currentStageId: null,
          sessionYear: '2025-2026',
          lastAction: null,
          lastActionDate: null,
        },
      ] as never);
      mockDb.bill.update.mockResolvedValue({} as never);

      await (
        service as unknown as {
          backfillBillStageIds: (
            regionId: string,
            patterns: { stageId: string; regex: RegExp }[],
          ) => Promise<void>;
        }
      ).backfillBillStageIds('california', [
        { stageId: 'failed-passage', regex: /failed passage/i },
      ]);

      expect(mockDb.bill.updateMany).not.toHaveBeenCalled();
      expect(mockDb.bill.update).toHaveBeenCalledWith({
        where: expect.objectContaining({
          id: 'bill-uuid',
          currentStageId: null,
        }),
        data: {
          currentStageId: 'failed-passage',
          isDead: true,
          isActive: false,
        },
      });
    });
  });

  describe('bill-status-summary merge (#823)', () => {
    const STAGE_PATTERNS = [
      { stageId: 'in_committee', regex: /Held in Committee/i },
      {
        stageId: 'passed_first_chamber',
        regex: /Passed Assembly|Passed Senate/i,
      },
    ];
    const STAGE_INPUTS = [
      {
        id: 'in_committee',
        name: 'In Committee',
        description: 'Bill is referred to a policy committee.',
      },
      {
        id: 'passed_first_chamber',
        name: 'Passed First Chamber',
        description: 'Bill cleared its house of origin.',
      },
    ];
    const STAGE_ID_SET = new Set(['in_committee', 'passed_first_chamber']);

    const mkBill = (overrides: Record<string, unknown> = {}) => ({
      id: 'bill-uuid',
      regionId: 'california',
      billNumber: 'AB 1',
      // The session in progress, not a fixed label: a bill from a session
      // that has ended is expired, so a hardcoded '2025-2026' turned these
      // active-bill cases into dead ones on 2027-01-01.
      sessionYear: computeActiveCaSessionYears(new Date())[0],
      title: 'A test bill.',
      subject: null,
      status: 'Senate - Held in Committee',
      authorName: null,
      fiscalImpact: null,
      fullTextUrl: 'https://example/text',
      currentStageId: null,
      lastAction: null,
      lastActionDate: null,
      ...overrides,
    });

    type ValidateStageId = (
      llmStage: string | undefined,
      bill: ReturnType<typeof mkBill>,
      stagePatterns: typeof STAGE_PATTERNS,
      stageIdSet: Set<string>,
    ) => string | null | undefined;

    const validateStageId = (svc: RegionSyncService) =>
      (
        svc as unknown as { validateStageId: ValidateStageId }
      ).validateStageId.bind(svc);

    describe('validateStageId — runtime taxonomy alignment', () => {
      it('accepts an LLM-returned stage id that exists in the region taxonomy', () => {
        const warnSpy = jest
          .spyOn(
            (service as unknown as { logger: { warn: jest.Mock } }).logger,
            'warn',
          )
          .mockImplementation(() => undefined);

        const result = validateStageId(service)(
          'in_committee',
          mkBill({ status: 'Senate - Held in Committee' }),
          STAGE_PATTERNS,
          STAGE_ID_SET,
        );

        expect(result).toBe('in_committee');
        // No fallback warn for the happy path.
        expect(warnSpy).not.toHaveBeenCalled();
      });

      it('falls back to pattern matcher on "unknown" and logs at DEBUG (expected, not a drift signal)', () => {
        // S-3: "unknown" is the documented "no stage fits" answer — it's
        // the expected path for bills mid-paperwork. Logging at warn would
        // drown the actual drift signal. Assert: NOT logged at warn, IS
        // logged at debug with outOfTaxonomy: false.
        const warnSpy = jest
          .spyOn(
            (service as unknown as { logger: { warn: jest.Mock } }).logger,
            'warn',
          )
          .mockImplementation(() => undefined);
        const debugSpy = jest
          .spyOn(
            (service as unknown as { logger: { debug: jest.Mock } }).logger,
            'debug',
          )
          .mockImplementation(() => undefined);

        const result = validateStageId(service)(
          'unknown',
          mkBill({ status: 'Senate - Held in Committee' }),
          STAGE_PATTERNS,
          STAGE_ID_SET,
        );

        expect(result).toBe('in_committee');
        expect(warnSpy).not.toHaveBeenCalled();
        expect(debugSpy).toHaveBeenCalledTimes(1);
        const [payload] = debugSpy.mock.calls[0];
        expect(payload).toMatchObject({
          event: 'bill_stage_resolution_fallback',
          billId: 'bill-uuid',
          billNumber: 'AB 1',
          regionId: 'california',
          llmStage: 'unknown',
          outOfTaxonomy: false,
          fallback: 'in_committee',
        });
      });

      it('falls back on out-of-taxonomy stage and logs at WARN (drift signal)', () => {
        // The LLM hallucinating "vetoed" when the region taxonomy doesn't
        // declare that stage is the exact failure mode the guard exists for.
        // S-3: this path stays at warn so log-based alerting catches drift.
        const warnSpy = jest
          .spyOn(
            (service as unknown as { logger: { warn: jest.Mock } }).logger,
            'warn',
          )
          .mockImplementation(() => undefined);

        const result = validateStageId(service)(
          'vetoed',
          mkBill({ status: 'Passed Assembly' }),
          STAGE_PATTERNS,
          STAGE_ID_SET,
        );

        expect(result).toBe('passed_first_chamber');
        expect(warnSpy).toHaveBeenCalledTimes(1);
        const [payload] = warnSpy.mock.calls[0];
        expect(payload).toMatchObject({
          event: 'bill_stage_resolution_fallback',
          llmStage: 'vetoed',
          outOfTaxonomy: true,
          fallback: 'passed_first_chamber',
        });
      });

      describe('a stage that would mark the bill dead needs the official status to agree', () => {
        const WITH_DEAD = new Set([...STAGE_ID_SET, 'failed-passage']);
        const quiet = () =>
          jest
            .spyOn(
              (service as unknown as { logger: { warn: jest.Mock } }).logger,
              'warn',
            )
            .mockImplementation(() => undefined);

        it('refuses an uncorroborated failed-passage and falls back', () => {
          // The one LLM stage choice that drops a live bill from the feed.
          const warn = quiet();

          const result = validateStageId(service)(
            'failed-passage',
            mkBill({ status: 'Senate - Held in Committee' }),
            STAGE_PATTERNS,
            WITH_DEAD,
          );

          expect(result).toBe('in_committee');
          expect(warn.mock.calls[0][0]).toMatchObject({
            event: 'bill_dead_stage_uncorroborated',
            llmStage: 'failed-passage',
          });
        });

        it('accepts failed-passage when the official status says the bill is dead', () => {
          const result = validateStageId(service)(
            'failed-passage',
            mkBill({ status: 'Inactive Bill - Failed Passage' }),
            STAGE_PATTERNS,
            WITH_DEAD,
          );

          expect(result).toBe('failed-passage');
        });
      });

      it('returns null when neither the LLM nor the pattern matcher resolves a stage', () => {
        // Total miss — the column stays NULL so the next sync can retry.
        // No llmStage means outOfTaxonomy=false → debug, not warn.
        const warnSpy = jest
          .spyOn(
            (service as unknown as { logger: { warn: jest.Mock } }).logger,
            'warn',
          )
          .mockImplementation(() => undefined);
        const debugSpy = jest
          .spyOn(
            (service as unknown as { logger: { debug: jest.Mock } }).logger,
            'debug',
          )
          .mockImplementation(() => undefined);

        const result = validateStageId(service)(
          undefined,
          mkBill({ status: 'Some weird status string no pattern catches' }),
          STAGE_PATTERNS,
          STAGE_ID_SET,
        );

        expect(result).toBeNull();
        expect(warnSpy).not.toHaveBeenCalled();
        expect(debugSpy).toHaveBeenCalledTimes(1);
      });
    });

    describe('writeStatusSummary — JSONB shape + status / stage / lastActionDate writes', () => {
      type WriteFn = (
        bill: ReturnType<typeof mkBill>,
        parsed: Record<string, unknown>,
        prompt: { promptVersion: string; promptHash: string },
        stagePatterns: typeof STAGE_PATTERNS,
        stageIdSet: Set<string>,
      ) => Promise<void>;

      const writeStatusSummary = (svc: RegionSyncService) =>
        (
          svc as unknown as { writeStatusSummary: WriteFn }
        ).writeStatusSummary.bind(svc);

      it('stores the { skip: true } sentinel without touching status / stage / lastActionDate', async () => {
        const updateMock = jest.fn().mockResolvedValue({});
        (service as unknown as { db: { bill: { update: jest.Mock } } }).db = {
          bill: { update: updateMock },
        };

        await writeStatusSummary(service)(
          mkBill(),
          { skip: true },
          { promptVersion: 'v3', promptHash: 'sha-v3' },
          STAGE_PATTERNS,
          STAGE_ID_SET,
        );

        expect(updateMock).toHaveBeenCalledTimes(1);
        const [args] = updateMock.mock.calls;
        expect(args[0]).toMatchObject({
          where: { id: 'bill-uuid' },
          data: expect.objectContaining({
            aiSummary: { skip: true },
            aiSummaryVersion: 'v3',
            // #1149 — the sentinel carries attribution too: "this
            // prompt+model decided to skip" is a provenance fact.
            aiSummaryPromptVersion: 'v3',
            aiSummaryPromptHash: 'sha-v3',
          }),
        });
        // Bill-state columns left untouched.
        expect(args[0].data).not.toHaveProperty('status');
        expect(args[0].data).not.toHaveProperty('currentStageId');
        expect(args[0].data).not.toHaveProperty('lastActionDate');
      });

      it("cannot kill a bill whose official status is active with an LLM 'Died'", async () => {
        // Owner decision, 2026-10-22: since F4 the status-page columns drive
        // isDead/isActive — feed inclusion — and this model reads the
        // full-text page, not the status page. Its status is not written,
        // and the flags are recomputed from the scraped one.
        const updateMock = jest.fn().mockResolvedValue({});
        (service as unknown as { db: { bill: { update: jest.Mock } } }).db = {
          bill: { update: updateMock },
        };

        await writeStatusSummary(service)(
          mkBill({ status: 'Active Bill - In Committee Process' }),
          {
            status: { raw: 'Inactive Bill - Died', stage: 'unknown' },
            summary: { plainEnglishSummary: 'Died in committee.' },
          },
          { promptVersion: 'v4', promptHash: 'sha-v4' },
          STAGE_PATTERNS,
          STAGE_ID_SET,
        );

        expect(updateMock).toHaveBeenCalledTimes(1);
        const { data } = updateMock.mock.calls[0][0];
        expect(data).not.toHaveProperty('status');
        expect(data).toMatchObject({ isDead: false, isActive: true });
      });

      it('recomputes isDead / isActive from the stage it does write (F4)', async () => {
        // The stage is still the LLM's (validated against the taxonomy),
        // and it moves the flags in the same update.
        const updateMock = jest.fn().mockResolvedValue({});
        (service as unknown as { db: { bill: { update: jest.Mock } } }).db = {
          bill: { update: updateMock },
        };

        await writeStatusSummary(service)(
          mkBill({ status: 'Active Bill - In Committee Process' }),
          {
            status: {
              raw: 'Senate - Held in Committee',
              stage: 'in_committee',
            },
            summary: { plainEnglishSummary: '...' },
          },
          { promptVersion: 'v4', promptHash: 'sha-v4' },
          STAGE_PATTERNS,
          STAGE_ID_SET,
        );

        expect(updateMock.mock.calls[0][0].data).toMatchObject({
          currentStageId: 'in_committee',
          isDead: false,
          isActive: true,
        });
      });

      it('leaves the stored stage alone when no stage resolves', async () => {
        // As null it CLEARED the stage: one `unknown` could erase a
        // failed-passage stage and, since F4, put a dead bill in the feed.
        const updateMock = jest.fn().mockResolvedValue({});
        (service as unknown as { db: { bill: { update: jest.Mock } } }).db = {
          bill: { update: updateMock },
        };

        await writeStatusSummary(service)(
          mkBill({
            status: 'Some weird status string no pattern catches',
            currentStageId: 'failed-passage',
          }),
          {
            status: { stage: 'unknown' },
            summary: { plainEnglishSummary: '...' },
          },
          { promptVersion: 'v1', promptHash: 'sha-v1' },
          STAGE_PATTERNS,
          STAGE_ID_SET,
        );

        const { data } = updateMock.mock.calls[0][0];
        expect(data).not.toHaveProperty('currentStageId');
        expect(data).toMatchObject({ isDead: true, isActive: false });
      });

      it('writes summary + validated stage on the happy path, and no status-page field', async () => {
        const updateMock = jest.fn().mockResolvedValue({});
        (service as unknown as { db: { bill: { update: jest.Mock } } }).db = {
          bill: { update: updateMock },
        };

        await writeStatusSummary(service)(
          mkBill(),
          {
            status: {
              raw: 'Senate - Held in Committee',
              stage: 'in_committee',
              lastActionDate: '2026-05-30',
              lastActionSnippet: 'Referred to Com. on JUD.',
            },
            summary: {
              plainEnglishSummary: 'Caps ADU fees.',
              topics: ['housing'],
              whoItAffects: ['homeowners'],
              fiscalImpact: { level: 'low', summary: 'Negligible.' },
              stakeholderImpact: 'Homeowners benefit.',
            },
          },
          { promptVersion: 'v4', promptHash: 'sha-v4' },
          STAGE_PATTERNS,
          STAGE_ID_SET,
        );

        expect(updateMock).toHaveBeenCalledTimes(1);
        const [args] = updateMock.mock.calls;
        expect(args[0].data).toMatchObject({
          aiSummary: {
            plainEnglishSummary: 'Caps ADU fees.',
            topics: ['housing'],
            whoItAffects: ['homeowners'],
            fiscalImpact: { level: 'low', summary: 'Negligible.' },
            stakeholderImpact: 'Homeowners benefit.',
          },
          aiSummaryVersion: 'v4',
          aiSummaryPromptVersion: 'v4',
          aiSummaryPromptHash: 'sha-v4',
          currentStageId: 'in_committee',
        });
        // The LLM returned all three; none is its to write (owner decision,
        // 2026-10-22 — the status page is their only source).
        for (const field of ['status', 'lastAction', 'lastActionDate']) {
          expect(args[0].data).not.toHaveProperty(field);
        }
      });

      it('falls through to pattern matcher when LLM stage is out-of-taxonomy', async () => {
        // End-to-end through writeStatusSummary — covers the wiring from
        // validateStageId back into the DB write.
        const updateMock = jest.fn().mockResolvedValue({});
        (service as unknown as { db: { bill: { update: jest.Mock } } }).db = {
          bill: { update: updateMock },
        };
        jest
          .spyOn(
            (service as unknown as { logger: { warn: jest.Mock } }).logger,
            'warn',
          )
          .mockImplementation(() => undefined);

        await writeStatusSummary(service)(
          // The fallback reads the OFFICIAL status now, not the LLM's raw.
          mkBill({ status: 'Passed Assembly' }),
          {
            status: {
              raw: 'Passed Assembly',
              stage: 'vetoed', // not in the region taxonomy
              lastActionDate: null,
              lastActionSnippet: null,
            },
            summary: { plainEnglishSummary: '...' },
          },
          { promptVersion: 'v1', promptHash: 'sha-v1' },
          STAGE_PATTERNS,
          STAGE_ID_SET,
        );

        const [args] = updateMock.mock.calls;
        expect(args[0].data.currentStageId).toBe('passed_first_chamber');
      });

      it.each([
        ['a valid date', '2026-05-30'],
        ['a future date', '2099-01-01'],
        ['an explicit null', null],
        ['an unparseable string', 'not-a-date'],
      ])(
        'never writes lastActionDate from the LLM, given %s',
        async (_name, lastActionDate) => {
          const updateMock = jest.fn().mockResolvedValue({});
          (service as unknown as { db: { bill: { update: jest.Mock } } }).db = {
            bill: { update: updateMock },
          };

          await writeStatusSummary(service)(
            mkBill(),
            {
              status: {
                raw: 'Status text',
                stage: 'in_committee',
                lastActionDate,
                lastActionSnippet: 'Referred to Com. on JUD.',
              },
              summary: { plainEnglishSummary: '...' },
            },
            { promptVersion: 'v1', promptHash: 'sha-v1' },
            STAGE_PATTERNS,
            STAGE_ID_SET,
          );

          const { data } = updateMock.mock.calls[0][0];
          expect(data).not.toHaveProperty('lastActionDate');
          expect(data).not.toHaveProperty('lastAction');
        },
      );
    });

    describe('parseStatusSummaryResponse — runtime payload guards', () => {
      type ParseFn = (
        text: string,
        billNumber: string,
      ) => Record<string, unknown> | null;
      const parse = (svc: RegionSyncService) =>
        (
          svc as unknown as { parseStatusSummaryResponse: ParseFn }
        ).parseStatusSummaryResponse.bind(svc);

      it('returns null when no JSON object slice can be extracted', () => {
        expect(parse(service)('no json here', 'AB 1')).toBeNull();
      });

      it('returns null when the parsed payload is an array (not the structured object)', () => {
        // The LLM occasionally returns `[]` instead of `{}` — storing that
        // verbatim would lock the bill out of the retry query.
        expect(parse(service)('[]', 'AB 1')).toBeNull();
      });

      it('returns null when the parsed payload is null (not the structured object)', () => {
        expect(parse(service)('null', 'AB 1')).toBeNull();
      });

      it('returns the structured object on a well-formed payload', () => {
        const result = parse(service)('{"skip":true}', 'AB 1');
        expect(result).toEqual({ skip: true });
      });
    });

    describe('enrichBillSummaries — taxonomy guard', () => {
      it('skips the summarize phase and logs a warn when the region has no lifecycle taxonomy', async () => {
        // promptClient + llm must be present, otherwise enrichBillSummaries
        // exits early on its own guard before reaching the taxonomy check.
        (
          service as unknown as { promptClient: object; llm: object }
        ).promptClient = {};
        (service as unknown as { promptClient: object; llm: object }).llm = {};

        const warnSpy = jest
          .spyOn(
            (service as unknown as { logger: { warn: jest.Mock } }).logger,
            'warn',
          )
          .mockImplementation(() => undefined);

        type EnrichFn = (
          regionId: string,
          stagePatterns: typeof STAGE_PATTERNS,
          lifecycleStages: typeof STAGE_INPUTS | null,
          maxBills?: number,
        ) => Promise<{ enriched: number; skipped: number; failed: number }>;
        const enrich = (
          service as unknown as { enrichBillSummaries: EnrichFn }
        ).enrichBillSummaries.bind(service);

        const result = await enrich(
          'california',
          STAGE_PATTERNS,
          null,
          undefined,
        );

        expect(result).toEqual({
          enriched: 0,
          skipped: 0,
          failed: 0,
          tooLarge: 0,
          truncated: 0,
        });
        const warnedMessages = warnSpy.mock.calls.map((c) => String(c.at(-1)));
        expect(
          warnedMessages.some((m) =>
            m.includes('no civics_blocks.lifecycleStages taxonomy'),
          ),
        ).toBe(true);
      });
    });

    describe('enrichBillSummaries — throughput (#889 follow-up)', () => {
      type EnrichFn = (
        regionId: string,
        stagePatterns: typeof STAGE_PATTERNS,
        lifecycleStages: typeof STAGE_INPUTS | null,
        maxBills?: number,
      ) => Promise<{ enriched: number; skipped: number; failed: number }>;

      const callEnrich = (): Promise<{
        enriched: number;
        skipped: number;
        failed: number;
      }> =>
        (
          service as unknown as { enrichBillSummaries: EnrichFn }
        ).enrichBillSummaries.bind(service)(
          'california',
          STAGE_PATTERNS,
          STAGE_INPUTS,
        );

      const setConcurrency = (n: number) => {
        (
          service as unknown as { billEnrichmentConcurrency: number }
        ).billEnrichmentConcurrency = n;
      };

      // Present-but-empty stubs satisfy the `!promptClient || !llm` guard;
      // enrichSingleBill itself is spied so they're never invoked.
      const setProviders = () => {
        (
          service as unknown as { promptClient: object; llm: object }
        ).promptClient = {};
        (service as unknown as { promptClient: object; llm: object }).llm = {};
      };

      /** Spy enrichSingleBill, tracking max concurrent in-flight calls. */
      const spyEnrichSingle = (outcomes?: Array<EnrichmentOutcome>) => {
        let inFlight = 0;
        let maxInFlight = 0;
        let call = 0;
        const spy = jest
          .spyOn(
            service as unknown as {
              enrichSingleBill: (...a: unknown[]) => Promise<unknown>;
            },
            'enrichSingleBill',
          )
          .mockImplementation(async () => {
            inFlight++;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise((r) => setTimeout(r, 5));
            inFlight--;
            const outcome = outcomes ? outcomes[call++] : 'enriched';
            return { outcome, tokensUsed: 10 };
          });
        return { spy, getMax: () => maxInFlight };
      };

      const seedCandidates = (n: number) => {
        const bills = Array.from({ length: n }, (_, i) =>
          mkBill({ id: `bill-${i}`, billNumber: `AB ${i}` }),
        );
        mockDb.bill.findMany.mockResolvedValue(bills as never);
      };

      beforeEach(() => setProviders());

      it('counts and labels too-large and truncated bills on their own (#1429)', async () => {
        seedCandidates(3);
        spyEnrichSingle(['tooLarge', 'truncated', 'enriched']);
        const item = jest.spyOn(SyncPhaseTracker.prototype, 'item');

        const result = await callEnrich();

        expect(result).toMatchObject({
          enriched: 1,
          tooLarge: 1,
          truncated: 1,
        });
        // The bucket is what puts "N too-large" in the phase-complete line.
        expect(item).toHaveBeenCalledWith(
          expect.objectContaining({
            name: 'AB 0',
            outcome: 'skipped',
            reason: 'too-large',
            extraCounters: ['too-large'],
          }),
        );
        expect(item).toHaveBeenCalledWith(
          expect.objectContaining({
            name: 'AB 1',
            outcome: 'error',
            reason: 'truncated',
            extraCounters: ['truncated'],
          }),
        );
      });

      it('runs bills in parallel batches when concurrency > 1 (max in-flight == concurrency)', async () => {
        setConcurrency(3);
        seedCandidates(7);
        const { getMax } = spyEnrichSingle();

        const result = await callEnrich();

        expect(getMax()).toBe(3);
        expect(result.enriched).toBe(7);
      });

      it('stays serial by default (max in-flight == 1)', async () => {
        // No setConcurrency → constructor default of 1.
        seedCandidates(4);
        const { getMax } = spyEnrichSingle();

        const result = await callEnrich();

        expect(getMax()).toBe(1);
        expect(result.enriched).toBe(4);
      });

      it('keeps tallies + token totals identical regardless of concurrency', async () => {
        setConcurrency(3);
        seedCandidates(5);
        // 3 enriched, 1 skipped, 1 failed → deterministic tally.
        spyEnrichSingle([
          'enriched',
          'skipped',
          'enriched',
          'failed',
          'enriched',
        ]);

        const result = await callEnrich();

        expect(result).toEqual({
          enriched: 3,
          skipped: 1,
          failed: 1,
          tooLarge: 0,
          truncated: 0,
        });
      });

      it('passes the configured requestTimeoutMs through to llm.generate', async () => {
        // Exercises enrichSingleBill directly (not spied) so the real
        // llm.generate call is observed. Stub the HTTP + prompt + LLM deps.
        const generate = jest
          .fn()
          .mockResolvedValue({ text: '{"skip":true}', tokensUsed: 5 });
        (service as unknown as { llm: unknown }).llm = { generate };
        (service as unknown as { promptClient: unknown }).promptClient = {
          getBillStatusSummaryPrompt: jest
            .fn()
            .mockResolvedValue({ promptText: 'P', promptVersion: 'v1' }),
        };
        jest
          .spyOn(
            service as unknown as {
              fetchUrlText: (u: string) => Promise<string>;
            },
            'fetchUrlText',
          )
          .mockResolvedValue('<html>body</html>');

        type EnrichSingleFn = (
          bill: ReturnType<typeof mkBill>,
          stagePatterns: typeof STAGE_PATTERNS,
          lifecycleStages: typeof STAGE_INPUTS,
          stageIdSet: Set<string>,
        ) => Promise<{ outcome: string; tokensUsed: number }>;
        await (
          service as unknown as { enrichSingleBill: EnrichSingleFn }
        ).enrichSingleBill.bind(service)(
          mkBill(),
          STAGE_PATTERNS,
          STAGE_INPUTS,
          STAGE_ID_SET,
        );

        expect(generate).toHaveBeenCalledWith(
          'P',
          expect.objectContaining({ requestTimeoutMs: 120_000 }),
        );
      });
    });

    /**
     * #1429. A summary counts as current for its sourceVersion once stored,
     * so a fluent summary of half a bill would never be regenerated. Neither a
     * refused bill nor a partial read may write one, and an existing summary
     * must survive the attempt.
     */
    describe('partial reads are never stored (#1429)', () => {
      type EnrichSingleFn = (
        bill: ReturnType<typeof mkBill>,
        stagePatterns: typeof STAGE_PATTERNS,
        lifecycleStages: typeof STAGE_INPUTS,
        stageIdSet: Set<string>,
      ) => Promise<{ outcome: string; tokensUsed: number }>;

      const run = () =>
        (
          service as unknown as { enrichSingleBill: EnrichSingleFn }
        ).enrichSingleBill.bind(service)(
          mkBill(),
          STAGE_PATTERNS,
          STAGE_INPUTS,
          STAGE_ID_SET,
        );

      const arrange = (generate: jest.Mock) => {
        (service as unknown as { llm: unknown }).llm = {
          generate,
          getModelName: () => 'nemotron',
          getModelDigest: () => Promise.resolve('sha256:abc'),
          isAvailable: () => Promise.resolve(true),
        };
        (service as unknown as { promptClient: unknown }).promptClient = {
          getBillStatusSummaryPrompt: jest.fn().mockResolvedValue({
            promptText: 'P',
            promptVersion: 'v1',
            promptHash: 'h',
          }),
        };
        jest
          .spyOn(
            service as unknown as {
              fetchUrlText: (u: string) => Promise<string>;
            },
            'fetchUrlText',
          )
          .mockResolvedValue('<html>body</html>');
        jest
          .spyOn(
            (service as unknown as { logger: { warn: jest.Mock } }).logger,
            'warn',
          )
          .mockImplementation(() => undefined);
        mockDb.bill.update.mockResolvedValue({} as never);
      };

      /** Every column any bill.update in the attempt wrote. */
      const writtenColumns = () =>
        mockDb.bill.update.mock.calls.flatMap(([args]) =>
          Object.keys((args as { data: object }).data),
        );

      it('asks the provider to refuse a bill that cannot fit', async () => {
        const generate = jest
          .fn()
          .mockResolvedValue({ text: '{"skip":true}', tokensUsed: 5 });
        arrange(generate);

        await run();

        expect(generate).toHaveBeenCalledWith(
          'P',
          expect.objectContaining({ refuseIfPromptExceedsContext: true }),
        );
      });

      it('does not store a summary the model wrote from part of the bill', async () => {
        arrange(
          jest.fn().mockResolvedValue({
            text: '{"summary":{"plainLanguage":"half a bill"}}',
            tokensUsed: 65600,
            tokensIn: 65538,
            promptTokensEstimated: 123000,
            promptTruncated: true,
          }),
        );

        const result = await run();

        expect(result.outcome).toBe('truncated');
        // Only the failure stamp: the existing summary, its sourceVersion
        // and its provenance are untouched, so the bill stays stale and is
        // retried, and a good summary is never replaced by a partial one.
        expect(writtenColumns()).toEqual(['aiSummaryFailedAt']);
      });

      it('records a refused bill without calling the model again', async () => {
        const generate = jest
          .fn()
          .mockRejectedValue(new PromptTooLargeError(150_000, 131_072, 2000));
        arrange(generate);

        const result = await run();

        expect(result).toEqual({ outcome: 'tooLarge', tokensUsed: 0 });
        expect(generate).toHaveBeenCalledTimes(1);
        expect(writtenColumns()).toEqual(['aiSummaryFailedAt']);
      });

      it('still stores a summary from a full read', async () => {
        arrange(
          jest.fn().mockResolvedValue({
            text: '{"skip":true}',
            tokensUsed: 40,
            tokensIn: 30,
            promptTokensEstimated: 30,
            promptTruncated: false,
          }),
        );

        const result = await run();

        expect(result.outcome).toBe('enriched');
        expect(writtenColumns()).toEqual(
          expect.arrayContaining(['aiSummary', 'aiSummaryFailedAt']),
        );
      });
    });
  });
});

// ─── Federal placeholder resolution ───────────────────────────────────────────

/**
 * #1638: the registry holds county plugins beside the state (their rate
 * limits are published from it), so the state loop must not take all of it.
 * A real PluginRegistryService is filled by the real reload path from these
 * rows, and every plugin a sync reaches is recorded.
 */
describe('RegionSyncService — sync depth reaches each county once (#1638)', () => {
  type Row = { name: string; parentRegionId: string | null; config: object };
  const countyConfig = (regionId: string) => ({
    regionId,
    dataSources: [{ dataType: DataType.MEETINGS, url: `https://${regionId}` }],
  });
  const rows: Row[] = [
    { name: 'california', parentRegionId: null, config: countyConfig('ca') },
    {
      name: 'california-sonoma',
      parentRegionId: 'california',
      config: countyConfig('sonoma'),
    },
    {
      name: 'california-napa',
      parentRegionId: 'california',
      config: countyConfig('napa'),
    },
  ];

  let service: RegionSyncService;
  let synced: string[];

  /** Answers the two queries the sync path makes: all local rows, and counties. */
  function rowsFor({ where }: { where: Record<string, unknown> }): Row[] {
    return rows.filter((row) => {
      if (typeof where.name === 'string' && row.name !== where.name) {
        return false;
      }
      return where.parentRegionId ? row.parentRegionId !== null : true;
    });
  }

  /**
   * The registered county instances report a type their DB configs don't
   * (REPRESENTATIVES), so a list built from the registry's counties shows.
   */
  function pluginFor(name: string): IRegionPlugin {
    const plugin = createMockPlugin();
    plugin.getName.mockReturnValue(name);
    plugin.getSupportedDataTypes.mockReturnValue(
      name === 'california'
        ? [DataType.PROPOSITIONS]
        : [DataType.REPRESENTATIVES],
    );
    return plugin;
  }

  beforeEach(async () => {
    const mockDb = createMockDbService();
    mockDb.regionPlugin.findMany.mockImplementation(
      rowsFor as unknown as typeof mockDb.regionPlugin.findMany,
    );
    mockDb.regionPlugin.findUnique.mockResolvedValue(null);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        { provide: REGION_CACHE, useValue: createMockCache() },
        RegionCacheService,
        {
          provide: PluginLoaderService,
          useValue: {
            loadPlugin: jest.fn(),
            buildPlugin: jest.fn(({ name }: { name: string }) =>
              pluginFor(name),
            ),
            loadFederalPlugin: jest.fn(),
            unloadPlugin: jest.fn(),
          },
        },
        PluginRegistryService,
        { provide: DbService, useValue: mockDb },
        { provide: 'SCRAPING_PIPELINE', useValue: {} },
        RegionSyncService,
        PropositionsSyncService,
        MeetingsSyncService,
        RepresentativesSyncService,
        CampaignFinanceSyncService,
        CivicsSyncService,
        RegionPluginService,
      ],
    }).compile();

    service = module.get(RegionSyncService);
    await service.onModuleInit();

    synced = [];
    jest
      .spyOn(
        service as unknown as { runPluginSync: () => Promise<unknown[]> },
        'runPluginSync',
      )
      .mockImplementation(async (...args: unknown[]) => {
        synced.push(args[1] as string);
        return [];
      });
  });

  afterEach(() => jest.restoreAllMocks());

  it.each([
    [SyncDepth.STATE, ['california']],
    [SyncDepth.COUNTY, ['california-napa', 'california-sonoma']],
    [SyncDepth.ALL, ['california', 'california-napa', 'california-sonoma']],
  ])('an unscoped %s sync reaches %j, each once', async (depth, expected) => {
    await service.syncAll(undefined, undefined, undefined, depth);

    expect([...synced].sort()).toEqual(expected);
  });

  // A county's own cron jobs name it and carry no depth, so they arrive as
  // STATE. Before #1638 they synced only because counties leaked into the
  // state loop; they must keep syncing, once.
  it.each([SyncDepth.STATE, SyncDepth.COUNTY, SyncDepth.ALL])(
    'a %s sync scoped to one county reaches that county once',
    async (depth) => {
      await service.syncAll(
        [DataType.MEETINGS],
        undefined,
        undefined,
        depth,
        'california-sonoma',
      );

      expect(synced).toEqual(['california-sonoma']);
    },
  );

  it.each([
    [SyncDepth.STATE, undefined, [DataType.PROPOSITIONS]],
    [SyncDepth.COUNTY, undefined, [DataType.MEETINGS]],
    [SyncDepth.ALL, undefined, [DataType.PROPOSITIONS, DataType.MEETINGS]],
    [SyncDepth.STATE, 'california-sonoma', [DataType.MEETINGS]],
  ])(
    'syncableDataTypes(%s, %s) fans out %j',
    async (depth, regionId, expected) => {
      expect(await service.syncableDataTypes(depth, regionId)).toEqual(
        expected,
      );
    },
  );

  it('an ALL sync scoped to the state reaches only the state', async () => {
    await service.syncAll(
      undefined,
      undefined,
      undefined,
      SyncDepth.ALL,
      'california',
    );

    expect(synced).toEqual(['california']);
  });
});

describe('RegionSyncService — federal placeholder resolution', () => {
  it('should resolve ${stateCode} in federal config when local config has stateCode', async () => {
    const mockDb = createMockDbService();
    const mockPlugin = createMockPlugin();

    const localRegistered: RegisteredPlugin = {
      name: 'test-provider',
      instance: mockPlugin,
      status: 'active',
      loadedAt: new Date(),
    };

    const mockRegistry: MockPluginRegistry = {
      register: jest.fn().mockResolvedValue(undefined),
      unregister: jest.fn().mockResolvedValue(undefined),
      getActive: jest.fn().mockReturnValue(mockPlugin),
      registerLocal: jest.fn().mockResolvedValue(undefined),
      replaceLocal: jest.fn().mockResolvedValue(undefined),
      registerFederal: jest.fn().mockResolvedValue(undefined),
      getLocal: jest.fn().mockReturnValue(mockPlugin),
      getFederal: jest.fn().mockReturnValue(mockPlugin),
      getAll: jest.fn().mockReturnValue([localRegistered]),
      getStatePlugins: jest.fn().mockReturnValue([localRegistered]),
      getActiveName: jest.fn().mockReturnValue('test-provider'),
      hasActive: jest.fn().mockReturnValue(true),
      getHealth: jest.fn(),
      getStatus: jest.fn(),
      onModuleDestroy: jest.fn(),
    };

    const mockLoader: MockPluginLoader = {
      loadPlugin: jest.fn().mockResolvedValue(mockPlugin),
      buildPlugin: jest.fn().mockReturnValue(mockPlugin),
      loadFederalPlugin: jest.fn().mockResolvedValue(mockPlugin),
      unloadPlugin: jest.fn().mockResolvedValue(undefined),
    };

    const localConfig = {
      name: 'california',
      enabled: true,
      config: {
        regionId: 'california',
        stateCode: 'CA',
        dataSources: [],
      },
    };

    const federalConfig = {
      name: 'federal',
      config: {
        regionId: 'federal',
        dataSources: [
          {
            url: 'https://api.open.fec.gov/v1/schedules/schedule_a/',
            dataType: 'campaign_finance',
            sourceType: 'api',
            api: {
              queryParams: {
                contributor_state: '${stateCode}',
                sort: '-date',
              },
            },
          },
          {
            url: 'https://www.fec.gov/files/bulk-downloads/2026/indiv26.zip',
            dataType: 'campaign_finance',
            sourceType: 'bulk_download',
            bulk: {
              filters: { STATE: '${stateCode}' },
            },
          },
        ],
      },
    };

    mockDb.regionPlugin.findMany.mockResolvedValue([localConfig] as never);
    mockDb.regionPlugin.findUnique.mockResolvedValue(federalConfig as never);
    mockDb.regionPlugin.upsert.mockResolvedValue({} as never);

    mockDb.proposition.findMany.mockResolvedValue([]);
    mockDb.proposition.updateMany.mockResolvedValue({ count: 0 } as never);
    mockDb.meeting.findMany.mockResolvedValue([]);
    mockDb.representative.findMany.mockResolvedValue([]);
    mockDb.civicsBlock.findMany.mockResolvedValue([]);
    (mockDb.$transaction as jest.Mock).mockImplementation(
      async (operations: Promise<unknown>[]) => Promise.all(operations),
    );

    const module = await Test.createTestingModule({
      providers: [
        { provide: REGION_CACHE, useValue: createMockCache() },
        RegionCacheService,
        { provide: PluginLoaderService, useValue: mockLoader },
        { provide: PluginRegistryService, useValue: mockRegistry },
        { provide: DbService, useValue: mockDb },
        RegionSyncService,
        PropositionsSyncService,
        MeetingsSyncService,
        RepresentativesSyncService,
        CampaignFinanceSyncService,
        CivicsSyncService,
        RegionPluginService,
      ],
    }).compile();

    const service = module.get<RegionSyncService>(RegionSyncService);
    await service.onModuleInit();

    expect(mockLoader.loadFederalPlugin).toHaveBeenCalledTimes(1);

    const resolvedConfig = mockLoader.loadFederalPlugin.mock.calls[0][0];
    const ds = resolvedConfig.dataSources;

    expect(ds[0].api.queryParams.contributor_state).toBe('CA');
    expect(ds[0].api.queryParams.sort).toBe('-date');
    expect(ds[1].bulk.filters.STATE).toBe('CA');
  });

  it('should warn and load unresolved federal config when no local config exists', async () => {
    const mockDb = createMockDbService();
    const mockPlugin = createMockPlugin();

    const localRegistered: RegisteredPlugin = {
      name: 'example',
      instance: mockPlugin,
      status: 'active',
      loadedAt: new Date(),
    };

    const mockRegistry: MockPluginRegistry = {
      register: jest.fn().mockResolvedValue(undefined),
      unregister: jest.fn().mockResolvedValue(undefined),
      getActive: jest.fn().mockReturnValue(mockPlugin),
      registerLocal: jest.fn().mockResolvedValue(undefined),
      replaceLocal: jest.fn().mockResolvedValue(undefined),
      registerFederal: jest.fn().mockResolvedValue(undefined),
      getLocal: jest.fn().mockReturnValue(mockPlugin),
      getFederal: jest.fn().mockReturnValue(mockPlugin),
      getAll: jest.fn().mockReturnValue([localRegistered]),
      getStatePlugins: jest.fn().mockReturnValue([localRegistered]),
      getActiveName: jest.fn().mockReturnValue('example'),
      hasActive: jest.fn().mockReturnValue(true),
      getHealth: jest.fn(),
      getStatus: jest.fn(),
      onModuleDestroy: jest.fn(),
    };

    const mockLoader: MockPluginLoader = {
      loadPlugin: jest.fn().mockResolvedValue(mockPlugin),
      buildPlugin: jest.fn().mockReturnValue(mockPlugin),
      loadFederalPlugin: jest.fn().mockResolvedValue(mockPlugin),
      unloadPlugin: jest.fn().mockResolvedValue(undefined),
    };

    const federalConfig = {
      name: 'federal',
      config: {
        regionId: 'federal',
        dataSources: [
          {
            url: 'https://api.open.fec.gov/v1/',
            dataType: 'campaign_finance',
            sourceType: 'api',
            api: { queryParams: { contributor_state: '${stateCode}' } },
          },
        ],
      },
    };

    mockDb.regionPlugin.findMany.mockResolvedValue([]);
    mockDb.regionPlugin.findUnique.mockResolvedValue(federalConfig as never);
    mockDb.regionPlugin.upsert.mockResolvedValue({} as never);

    mockDb.proposition.findMany.mockResolvedValue([]);
    mockDb.proposition.updateMany.mockResolvedValue({ count: 0 } as never);
    mockDb.meeting.findMany.mockResolvedValue([]);
    mockDb.representative.findMany.mockResolvedValue([]);
    mockDb.civicsBlock.findMany.mockResolvedValue([]);
    (mockDb.$transaction as jest.Mock).mockImplementation(
      async (operations: Promise<unknown>[]) => Promise.all(operations),
    );

    const module = await Test.createTestingModule({
      providers: [
        { provide: REGION_CACHE, useValue: createMockCache() },
        RegionCacheService,
        { provide: PluginLoaderService, useValue: mockLoader },
        { provide: PluginRegistryService, useValue: mockRegistry },
        { provide: DbService, useValue: mockDb },
        RegionSyncService,
        PropositionsSyncService,
        MeetingsSyncService,
        RepresentativesSyncService,
        CampaignFinanceSyncService,
        CivicsSyncService,
        RegionPluginService,
      ],
    }).compile();

    const service = module.get<RegionSyncService>(RegionSyncService);
    await service.onModuleInit();

    expect(mockLoader.loadFederalPlugin).toHaveBeenCalledTimes(1);
    const resolvedConfig = mockLoader.loadFederalPlugin.mock.calls[0][0];
    expect(
      resolvedConfig.dataSources[0].api.queryParams.contributor_state,
    ).toBe('${stateCode}');
  });
});

// ─── Campaign finance sync ─────────────────────────────────────────────────────

describe('RegionSyncService — campaign finance sync', () => {
  let service: RegionSyncService;
  let mockDb: MockDbClient;
  let mockPlugin: jest.Mocked<IRegionPlugin> & {
    fetchCampaignFinance: jest.Mock;
  };

  const mockCampaignFinanceResult = {
    committees: [],
    contributions: [
      {
        externalId: 'CONT-1',
        committeeId: 'C001',
        donorName: 'Jane Smith',
        donorType: 'individual',
        amount: 500,
        date: new Date('2026-01-15'),
        sourceSystem: 'fec',
      },
      {
        externalId: 'CONT-2',
        committeeId: 'C001',
        donorName: 'John Doe',
        donorType: 'individual',
        amount: 250,
        date: new Date('2026-02-01'),
        sourceSystem: 'fec',
      },
    ],
    expenditures: [
      {
        externalId: 'EXP-1',
        committeeId: 'C001',
        payeeName: 'Ad Agency LLC',
        amount: 10000,
        date: new Date('2026-03-01'),
        sourceSystem: 'fec',
      },
    ],
    independentExpenditures: [
      {
        externalId: 'IE-1',
        committeeId: 'C002',
        committeeName: 'Super PAC',
        supportOrOppose: 'support',
        amount: 50000,
        date: new Date('2026-06-01'),
        sourceSystem: 'fec',
      },
    ],
    committeeMeasureFilings: [],
    cvrFilings: [],
    filingSummaries: [],
  };

  beforeEach(async () => {
    mockDb = createMockDbService();
    mockPlugin = {
      ...createMockPlugin(),
      fetchCampaignFinance: jest
        .fn()
        .mockResolvedValue(mockCampaignFinanceResult),
      getSupportedDataTypes: jest
        .fn()
        .mockReturnValue([
          DataType.PROPOSITIONS,
          DataType.MEETINGS,
          DataType.REPRESENTATIVES,
          DataType.CAMPAIGN_FINANCE,
        ]),
    };

    const localRegistered: RegisteredPlugin = {
      name: 'test-provider',
      instance: mockPlugin as unknown as IRegionPlugin,
      status: 'active',
      loadedAt: new Date(),
    };

    const mockRegistry: MockPluginRegistry = {
      register: jest.fn().mockResolvedValue(undefined),
      unregister: jest.fn().mockResolvedValue(undefined),
      getActive: jest.fn().mockReturnValue(mockPlugin),
      registerLocal: jest.fn().mockResolvedValue(undefined),
      replaceLocal: jest.fn().mockResolvedValue(undefined),
      registerFederal: jest.fn().mockResolvedValue(undefined),
      getLocal: jest.fn().mockReturnValue(mockPlugin),
      getFederal: jest.fn().mockReturnValue(undefined),
      getAll: jest.fn().mockReturnValue([localRegistered]),
      getStatePlugins: jest.fn().mockReturnValue([localRegistered]),
      getActiveName: jest.fn().mockReturnValue('test-provider'),
      hasActive: jest.fn().mockReturnValue(true),
      getHealth: jest.fn(),
      getStatus: jest.fn(),
      onModuleDestroy: jest.fn(),
    };

    const mockLoader: MockPluginLoader = {
      loadPlugin: jest.fn().mockResolvedValue(mockPlugin),
      buildPlugin: jest.fn().mockReturnValue(mockPlugin),
      loadFederalPlugin: jest.fn().mockResolvedValue(mockPlugin),
      unloadPlugin: jest.fn().mockResolvedValue(undefined),
    };

    mockDb.regionPlugin.findMany.mockResolvedValue([]);
    mockDb.regionPlugin.findUnique.mockResolvedValue(null);
    mockDb.regionPlugin.upsert.mockResolvedValue({} as never);

    let committeeCallCount = 0;
    mockDb.committee.findMany.mockImplementation((() => {
      committeeCallCount++;
      if (committeeCallCount <= 1) return Promise.resolve([]);
      return Promise.resolve([
        { externalId: 'C001', id: 'uuid-c001' },
        { externalId: 'C002', id: 'uuid-c002' },
      ]);
    }) as never);
    mockDb.committee.create.mockResolvedValue({} as never);

    mockDb.contribution.findMany.mockResolvedValue([]);
    mockDb.contribution.upsert.mockResolvedValue({} as never);

    mockDb.expenditure.findMany.mockResolvedValue([]);
    mockDb.expenditure.upsert.mockResolvedValue({} as never);

    mockDb.independentExpenditure.findMany.mockResolvedValue([]);
    mockDb.independentExpenditure.upsert.mockResolvedValue({} as never);

    mockDb.proposition.findMany.mockResolvedValue([]);
    mockDb.proposition.updateMany.mockResolvedValue({ count: 0 } as never);
    mockDb.meeting.findMany.mockResolvedValue([]);
    mockDb.representative.findMany.mockResolvedValue([]);
    mockDb.civicsBlock.findMany.mockResolvedValue([]);

    (mockDb.$transaction as jest.Mock).mockImplementation(
      async (operations: Promise<unknown>[]) => Promise.all(operations),
    );

    const module = await Test.createTestingModule({
      providers: [
        { provide: REGION_CACHE, useValue: createMockCache() },
        RegionCacheService,
        { provide: PluginLoaderService, useValue: mockLoader },
        { provide: PluginRegistryService, useValue: mockRegistry },
        { provide: DbService, useValue: mockDb },
        RegionSyncService,
        PropositionsSyncService,
        MeetingsSyncService,
        RepresentativesSyncService,
        CampaignFinanceSyncService,
        CivicsSyncService,
        RegionPluginService,
      ],
    }).compile();

    service = module.get<RegionSyncService>(RegionSyncService);
    await service.onModuleInit();
  });

  it('should create contributions, expenditures, and independent expenditures via syncAll', async () => {
    const results = await service.syncAll();

    const cfResult = results.find(
      (r) => r.dataType === DataType.CAMPAIGN_FINANCE,
    );
    expect(cfResult).toBeDefined();
    expect(cfResult!.itemsProcessed).toBe(4);
    expect(cfResult!.itemsCreated).toBe(4);
    expect(cfResult!.itemsUpdated).toBe(0);
  });

  it('should update existing records matched by externalId via syncAll', async () => {
    mockDb.contribution.findMany.mockResolvedValue([
      { externalId: 'CONT-1' } as never,
    ]);

    const results = await service.syncAll();

    const cfResult = results.find(
      (r) => r.dataType === DataType.CAMPAIGN_FINANCE,
    );
    expect(cfResult).toBeDefined();
    expect(cfResult!.itemsProcessed).toBe(4);
    expect(cfResult!.itemsCreated).toBe(3);
    expect(cfResult!.itemsUpdated).toBe(1);
  });

  it('should handle provider without fetchCampaignFinance (returns 0 processed)', async () => {
    const result = await service.syncDataType(DataType.CAMPAIGN_FINANCE);

    expect(result.itemsProcessed).toBe(0);
    expect(result.itemsCreated).toBe(0);
    expect(result.itemsUpdated).toBe(0);
  });

  it('should handle empty campaign finance result via syncAll', async () => {
    mockPlugin.fetchCampaignFinance.mockResolvedValue({
      ...emptyCampaignFinanceResult(),
    });

    const results = await service.syncAll();

    const cfResult = results.find(
      (r) => r.dataType === DataType.CAMPAIGN_FINANCE,
    );
    expect(cfResult).toBeDefined();
    expect(cfResult!.itemsProcessed).toBe(0);
    expect(cfResult!.itemsCreated).toBe(0);
  });

  it('creates committee stubs with the sourceSystem of the referencing record (#634)', async () => {
    mockPlugin.fetchCampaignFinance.mockResolvedValue({
      committees: [],
      contributions: [
        {
          externalId: 'CONT-CAL-1',
          committeeId: 'CAL-COMMITTEE-1',
          donorName: 'Jane Donor',
          donorType: 'individual',
          amount: 100,
          date: new Date('2026-01-15'),
          sourceSystem: 'cal_access',
        },
      ],
      expenditures: [],
      independentExpenditures: [
        {
          externalId: 'IE-FEC-1',
          committeeId: 'FEC-COMMITTEE-1',
          committeeName: 'Some PAC',
          supportOrOppose: 'support',
          amount: 5000,
          date: new Date('2026-02-15'),
          sourceSystem: 'fec',
        },
      ],
      committeeMeasureFilings: [],
      cvrFilings: [],
      filingSummaries: [],
    });

    await service.syncAll();

    const stubCreations = mockDb.committee.create.mock.calls.map(
      ([args]) => args.data,
    );
    const calAccessStub = stubCreations.find(
      (d: { externalId: string }) => d.externalId === 'CAL-COMMITTEE-1',
    );
    const fecStub = stubCreations.find(
      (d: { externalId: string }) => d.externalId === 'FEC-COMMITTEE-1',
    );
    expect(calAccessStub).toBeDefined();
    expect(calAccessStub!.sourceSystem).toBe('cal_access');
    expect(fecStub).toBeDefined();
    expect(fecStub!.sourceSystem).toBe('fec');
  });
});

// ─── Cache invalidation and batch transactions ─────────────────────────────────

describe('RegionSyncService — cache invalidation and batch transactions', () => {
  let service: RegionSyncService;
  let mockDb: MockDbClient;
  let mockPlugin: jest.Mocked<IRegionPlugin>;
  let mockCache: ReturnType<typeof createMockCache>;

  beforeEach(async () => {
    mockDb = createMockDbService();
    mockPlugin = createMockPlugin();
    mockCache = createMockCache();

    const localRegistered: RegisteredPlugin = {
      name: 'test-provider',
      instance: mockPlugin,
      status: 'active',
      loadedAt: new Date(),
    };

    const mockRegistry: MockPluginRegistry = {
      register: jest.fn().mockResolvedValue(undefined),
      unregister: jest.fn().mockResolvedValue(undefined),
      getActive: jest.fn().mockReturnValue(mockPlugin),
      registerLocal: jest.fn().mockResolvedValue(undefined),
      replaceLocal: jest.fn().mockResolvedValue(undefined),
      registerFederal: jest.fn().mockResolvedValue(undefined),
      getLocal: jest.fn().mockReturnValue(mockPlugin),
      getFederal: jest.fn().mockReturnValue(undefined),
      getAll: jest.fn().mockReturnValue([localRegistered]),
      getStatePlugins: jest.fn().mockReturnValue([localRegistered]),
      getActiveName: jest.fn().mockReturnValue('test-provider'),
      hasActive: jest.fn().mockReturnValue(true),
      getHealth: jest.fn(),
      getStatus: jest.fn(),
      onModuleDestroy: jest.fn(),
    };

    const mockLoader: MockPluginLoader = {
      loadPlugin: jest.fn().mockResolvedValue(mockPlugin),
      buildPlugin: jest.fn().mockReturnValue(mockPlugin),
      loadFederalPlugin: jest.fn().mockResolvedValue(mockPlugin),
      unloadPlugin: jest.fn().mockResolvedValue(undefined),
    };

    mockDb.regionPlugin.findMany.mockResolvedValue([]);
    mockDb.regionPlugin.findUnique.mockResolvedValue(null);
    mockDb.regionPlugin.upsert.mockResolvedValue({} as never);

    mockDb.proposition.findMany.mockResolvedValue([]);
    mockDb.proposition.count.mockResolvedValue(0);
    mockDb.proposition.updateMany.mockResolvedValue({ count: 0 } as never);
    mockDb.meeting.findMany.mockResolvedValue([]);
    mockDb.meeting.count.mockResolvedValue(0);
    mockDb.representative.findMany.mockResolvedValue([]);
    mockDb.representative.count.mockResolvedValue(0);
    mockDb.civicsBlock.findMany.mockResolvedValue([]);

    (mockDb.$transaction as jest.Mock).mockImplementation(
      async (operations: Promise<unknown>[]) => {
        return Promise.all(operations);
      },
    );

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        { provide: REGION_CACHE, useValue: mockCache },
        RegionCacheService,
        { provide: PluginLoaderService, useValue: mockLoader },
        { provide: PluginRegistryService, useValue: mockRegistry },
        { provide: DbService, useValue: mockDb },
        RegionSyncService,
        PropositionsSyncService,
        MeetingsSyncService,
        RepresentativesSyncService,
        CampaignFinanceSyncService,
        CivicsSyncService,
        RegionPluginService,
      ],
    }).compile();

    service = module.get<RegionSyncService>(RegionSyncService);
    await service.onModuleInit();
  });

  describe('cache invalidation', () => {
    it('should invalidate proposition cache after syncPropositions', async () => {
      mockCache.keys.mockResolvedValueOnce([
        'propositions:0:10',
        'propositions:10:10',
      ]);

      await service.syncDataType(DataType.PROPOSITIONS);

      expect(mockCache.keys).toHaveBeenCalled();
      expect(mockCache.delete).toHaveBeenCalledWith('propositions:0:10');
      expect(mockCache.delete).toHaveBeenCalledWith('propositions:10:10');
    });

    it('should invalidate meeting cache after syncMeetings', async () => {
      mockCache.keys.mockResolvedValueOnce(['meetings:0:10']);

      await service.syncDataType(DataType.MEETINGS);

      expect(mockCache.delete).toHaveBeenCalledWith('meetings:0:10');
    });

    it('should invalidate representative cache after syncRepresentatives', async () => {
      mockCache.keys.mockResolvedValueOnce(['representatives:0:10:all']);

      await service.syncDataType(DataType.REPRESENTATIVES);

      expect(mockCache.delete).toHaveBeenCalledWith('representatives:0:10:all');
    });
  });

  describe('batch transactions', () => {
    it('should chunk large datasets into multiple transactions', async () => {
      const manyPropositions = Array.from({ length: 1200 }, (_, i) => ({
        externalId: `prop-${i}`,
        title: `Proposition ${i}`,
        summary: `Summary ${i}`,
        fullText: undefined,
        status: PropositionStatus.PENDING,
        electionDate: undefined,
        sourceUrl: undefined,
      }));
      mockPlugin.fetchPropositions.mockResolvedValueOnce(manyPropositions);

      await service.syncDataType(DataType.PROPOSITIONS);

      // 1200 items / 500 chunk size = 3 transaction calls
      expect(mockDb.$transaction).toHaveBeenCalledTimes(3);
    });

    it('should use single transaction for small datasets', async () => {
      await service.syncDataType(DataType.PROPOSITIONS);

      expect(mockDb.$transaction).toHaveBeenCalledTimes(1);
    });
  });
});

// ─── Proposition analysis wiring ──────────────────────────────────────────────

describe('RegionSyncService — proposition analysis wiring', () => {
  async function buildService(
    opts: {
      analyzer?: Partial<jest.Mocked<PropositionAnalysisService>>;
    } = {},
  ) {
    const mockDb = createMockDbService();
    mockDb.regionPlugin.findMany.mockResolvedValue([]);
    mockDb.regionPlugin.findUnique.mockResolvedValue(null);
    mockDb.regionPlugin.upsert.mockResolvedValue({} as never);
    mockDb.proposition.findMany.mockResolvedValue([]);
    mockDb.proposition.updateMany.mockResolvedValue({ count: 0 } as never);
    mockDb.meeting.findMany.mockResolvedValue([]);
    mockDb.representative.findMany.mockResolvedValue([]);
    mockDb.civicsBlock.findMany.mockResolvedValue([]);
    (mockDb.$transaction as jest.Mock).mockImplementation(
      async (operations: Promise<unknown>[]) => Promise.all(operations),
    );

    const mockPlugin = {
      getName: jest.fn().mockReturnValue('test-provider'),
      getRegionInfo: jest.fn().mockReturnValue({
        id: 'r',
        name: 'R',
        description: 'd',
        timezone: 'America/Los_Angeles',
      }),
      getSupportedDataTypes: jest.fn().mockReturnValue([DataType.PROPOSITIONS]),
      getProviderName: jest.fn().mockReturnValue('test-provider'),
      getVersion: jest.fn().mockReturnValue('1.0.0'),
      initialize: jest.fn(),
      destroy: jest.fn(),
      healthCheck: jest.fn(),
      fetchPropositions: jest.fn().mockResolvedValue([]),
      fetchMeetings: jest.fn().mockResolvedValue([]),
      fetchRepresentatives: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<IRegionPlugin>;

    const localRegistered: RegisteredPlugin = {
      name: 'test-provider',
      instance: mockPlugin,
      status: 'active',
      loadedAt: new Date(),
    };

    const mockRegistry = {
      register: jest.fn(),
      unregister: jest.fn(),
      getActive: jest.fn().mockReturnValue(mockPlugin),
      registerLocal: jest.fn(),
      registerFederal: jest.fn(),
      getLocal: jest.fn().mockReturnValue(mockPlugin),
      replaceLocal: jest.fn().mockResolvedValue(undefined),
      getFederal: jest.fn().mockReturnValue(undefined),
      getAll: jest.fn().mockReturnValue([localRegistered]),
      getStatePlugins: jest.fn().mockReturnValue([localRegistered]),
      getActiveName: jest.fn().mockReturnValue('test-provider'),
      hasActive: jest.fn().mockReturnValue(true),
      getHealth: jest.fn(),
      getStatus: jest.fn(),
      onModuleDestroy: jest.fn(),
    };
    const mockLoader = {
      loadPlugin: jest.fn().mockResolvedValue(mockPlugin),
      buildPlugin: jest.fn().mockReturnValue(mockPlugin),
      loadFederalPlugin: jest.fn().mockResolvedValue(mockPlugin),
      unloadPlugin: jest.fn(),
    };
    const mockCache = {
      get: jest.fn(),
      set: jest.fn(),
      delete: jest.fn(),
      destroy: jest.fn(),
      keys: jest.fn().mockResolvedValue([]),
    };

    const analyzer = {
      generate: jest.fn().mockResolvedValue(true),
      generateMissing: jest.fn().mockResolvedValue(undefined),
      // S4: the sync selects the stale measures and analyses each as a job
      // (inline here — no queue is bound).
      stampAndSelectStale: jest.fn().mockResolvedValue({
        live: { promptHash: 'p', modelDigest: 'd', configHash: 'c' },
        pending: [
          { id: 'id-1', externalId: 'SCA 1', fullTextHash: 'h1' },
          { id: 'id-2', externalId: 'SCA 2', fullTextHash: 'h2' },
        ],
      }),
      analyseOne: jest.fn().mockResolvedValue('updated'),
      ...opts.analyzer,
    } as unknown as jest.Mocked<PropositionAnalysisService>;

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        { provide: REGION_CACHE, useValue: mockCache },
        RegionCacheService,
        { provide: PluginLoaderService, useValue: mockLoader },
        { provide: PluginRegistryService, useValue: mockRegistry },
        { provide: DbService, useValue: mockDb },
        { provide: PropositionAnalysisService, useValue: analyzer },
        RegionSyncService,
        PropositionsSyncService,
        MeetingsSyncService,
        RepresentativesSyncService,
        CampaignFinanceSyncService,
        CivicsSyncService,
        RegionPluginService,
      ],
    }).compile();

    const svc = module.get<RegionSyncService>(RegionSyncService);
    await svc.onModuleInit();
    return { service: svc, analyzer, mockPlugin, mockDb, mockCache };
  }

  describe('regeneratePropositionAnalysis', () => {
    it('forwards to the analyzer with force=true and invalidates cache on success', async () => {
      const { service, analyzer, mockCache } = await buildService();
      mockCache.keys.mockResolvedValue(['propositions:all', 'meetings:all']);
      analyzer.generate.mockResolvedValue(true);

      const result = await service.regeneratePropositionAnalysis('prop-1');

      expect(result).toBe(true);
      expect(analyzer.generate).toHaveBeenCalledWith('prop-1', true);
      expect(mockCache.delete).toHaveBeenCalledWith('propositions:all');
      expect(mockCache.delete).not.toHaveBeenCalledWith('meetings:all');
    });

    it('does not invalidate cache when the analyzer reports no work was done', async () => {
      const { service, analyzer, mockCache } = await buildService();
      analyzer.generate.mockResolvedValue(false);

      const result = await service.regeneratePropositionAnalysis('prop-1');

      expect(result).toBe(false);
      expect(mockCache.delete).not.toHaveBeenCalled();
    });
  });

  describe('regeneratePropositionAnalysis when analyzer is not provided', () => {
    it('returns false when the optional dependency is absent', async () => {
      const mockDb = createMockDbService();
      mockDb.regionPlugin.findMany.mockResolvedValue([]);
      mockDb.regionPlugin.findUnique.mockResolvedValue(null);
      mockDb.regionPlugin.upsert.mockResolvedValue({} as never);

      const mockPlugin = {
        getName: jest.fn().mockReturnValue('test-provider'),
        getRegionInfo: jest.fn().mockReturnValue({
          id: 'r',
          name: 'R',
          description: 'd',
          timezone: 'UTC',
        }),
        getSupportedDataTypes: jest
          .fn()
          .mockReturnValue([DataType.PROPOSITIONS]),
        getProviderName: jest.fn().mockReturnValue('test-provider'),
        fetchPropositions: jest.fn().mockResolvedValue([]),
        fetchMeetings: jest.fn().mockResolvedValue([]),
        fetchRepresentatives: jest.fn().mockResolvedValue([]),
      } as unknown as jest.Mocked<IRegionPlugin>;

      const mockRegistry = {
        register: jest.fn(),
        unregister: jest.fn(),
        getActive: jest.fn().mockReturnValue(mockPlugin),
        registerLocal: jest.fn(),
        registerFederal: jest.fn(),
        getLocal: jest.fn().mockReturnValue(mockPlugin),
        replaceLocal: jest.fn().mockResolvedValue(undefined),
        getFederal: jest.fn().mockReturnValue(undefined),
        getAll: jest.fn().mockReturnValue([]),
        getStatePlugins: jest.fn().mockReturnValue([]),
        getActiveName: jest.fn().mockReturnValue('test-provider'),
        hasActive: jest.fn().mockReturnValue(true),
        getHealth: jest.fn(),
        getStatus: jest.fn(),
        onModuleDestroy: jest.fn(),
      };
      const mockLoader = {
        loadPlugin: jest.fn().mockResolvedValue(mockPlugin),
        buildPlugin: jest.fn().mockReturnValue(mockPlugin),
        loadFederalPlugin: jest.fn().mockResolvedValue(mockPlugin),
        unloadPlugin: jest.fn(),
      };
      const mockCache = {
        get: jest.fn(),
        set: jest.fn(),
        delete: jest.fn(),
        destroy: jest.fn(),
        keys: jest.fn().mockResolvedValue([]),
      };

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          { provide: REGION_CACHE, useValue: mockCache },
          RegionCacheService,
          { provide: PluginLoaderService, useValue: mockLoader },
          { provide: PluginRegistryService, useValue: mockRegistry },
          { provide: DbService, useValue: mockDb },
          RegionSyncService,
          PropositionsSyncService,
          MeetingsSyncService,
          RepresentativesSyncService,
          CampaignFinanceSyncService,
          CivicsSyncService,
          RegionPluginService,
        ],
      }).compile();

      const svc = module.get<RegionSyncService>(RegionSyncService);
      await svc.onModuleInit();

      const result = await svc.regeneratePropositionAnalysis('prop-1');
      expect(result).toBe(false);
    });
  });

  describe('post-sync analyzer hook', () => {
    const syncOne = async (analyzerOverrides = {}) => {
      const built = await buildService({ analyzer: analyzerOverrides });
      built.mockPlugin.fetchPropositions.mockResolvedValueOnce([
        {
          externalId: 'SCA 1',
          title: 'Test',
          summary: 'sum',
          status: PropositionStatus.PENDING,
        } as Proposition,
      ]);
      const result = await built.service.syncDataType(DataType.PROPOSITIONS);
      return { ...built, result };
    };

    it('analyses every stale measure after a propositions sync, one job each (S4)', async () => {
      const { analyzer } = await syncOne();

      expect(analyzer.stampAndSelectStale).toHaveBeenCalledTimes(1);
      expect(analyzer.analyseOne.mock.calls).toEqual([['id-1'], ['id-2']]);
    });

    it('keeps the sync result successful when a measure fails transiently', async () => {
      const { analyzer, result } = await syncOne({
        analyseOne: jest
          .fn()
          .mockRejectedValue(new Error('failed transiently (llm_error)')),
      });

      expect(result.errors).toEqual([]);
      expect(analyzer.analyseOne).toHaveBeenCalledTimes(2);
    });

    it('keeps the sync result successful when the selection itself throws', async () => {
      const { analyzer, result } = await syncOne({
        stampAndSelectStale: jest
          .fn()
          .mockRejectedValue(new Error('analyzer down')),
      });

      expect(result.errors).toEqual([]);
      expect(analyzer.analyseOne).not.toHaveBeenCalled();
    });

    it('stops the phase after consecutive failures, waits, and still succeeds the sync', async () => {
      const stale = Array.from({ length: 8 }, (_, i) => ({
        id: `id-${i}`,
        externalId: `M${i}`,
        fullTextHash: `h${i}`,
      }));
      const { analyzer, result } = await syncOne({
        stampAndSelectStale: jest.fn().mockResolvedValue({
          live: { promptHash: 'p', modelDigest: 'd', configHash: 'c' },
          pending: stale,
        }),
        analyseOne: jest.fn().mockResolvedValue('failed'),
      });

      // The tracker's consecutive-failure abort (5) stops the phase.
      expect(analyzer.analyseOne).toHaveBeenCalledTimes(5);
      expect(result.errors).toEqual([]);
    });

    it('counts an unrecognised job result as a failure', async () => {
      const stale = Array.from({ length: 6 }, (_, i) => ({
        id: `id-${i}`,
        externalId: `M${i}`,
        fullTextHash: `h${i}`,
      }));
      const { analyzer } = await syncOne({
        stampAndSelectStale: jest.fn().mockResolvedValue({
          live: { promptHash: 'p', modelDigest: 'd', configHash: 'c' },
          pending: stale,
        }),
        analyseOne: jest.fn().mockResolvedValue('exploded'),
      });

      // As failures they trip the abort; counted as anything else they
      // would not.
      expect(analyzer.analyseOne).toHaveBeenCalledTimes(5);
    });

    it('invalidates the propositions cache only when an analysis was written', async () => {
      const written = await syncOne();
      const nothing = await syncOne({
        analyseOne: jest.fn().mockResolvedValue('unchanged'),
      });

      // Each invalidation lists the cache's keys once.
      expect(written.mockCache.keys.mock.calls.length).toBe(
        nothing.mockCache.keys.mock.calls.length + 1,
      );
    });
  });
});

// ─── Proposition finance wiring ────────────────────────────────────────────────

describe('RegionSyncService — proposition finance wiring', () => {
  async function buildService(
    opts: {
      linker?: { linkAll: jest.Mock };
    } = {},
  ) {
    const mockDb = createMockDbService();
    mockDb.regionPlugin.findMany.mockResolvedValue([]);
    mockDb.regionPlugin.findUnique.mockResolvedValue(null);
    mockDb.regionPlugin.upsert.mockResolvedValue({} as never);
    mockDb.proposition.findMany.mockResolvedValue([]);
    mockDb.committee.findMany.mockResolvedValue([]);
    mockDb.contribution.findMany.mockResolvedValue([]);
    mockDb.expenditure.findMany.mockResolvedValue([]);
    mockDb.independentExpenditure.findMany.mockResolvedValue([]);
    (mockDb.$transaction as jest.Mock).mockImplementation(
      async (operations: Promise<unknown>[]) => Promise.all(operations),
    );

    const fetchCampaignFinance = jest.fn().mockResolvedValue({
      ...emptyCampaignFinanceResult(),
    });

    const mockPlugin = {
      getName: jest.fn().mockReturnValue('test'),
      getRegionInfo: jest.fn().mockReturnValue({
        id: 'r',
        name: 'R',
        description: 'd',
        timezone: 'America/Los_Angeles',
      }),
      getSupportedDataTypes: jest
        .fn()
        .mockReturnValue([DataType.CAMPAIGN_FINANCE]),
      getProviderName: jest.fn().mockReturnValue('test'),
      fetchPropositions: jest.fn().mockResolvedValue([]),
      fetchMeetings: jest.fn().mockResolvedValue([]),
      fetchRepresentatives: jest.fn().mockResolvedValue([]),
      fetchCampaignFinance,
    } as unknown as jest.Mocked<IRegionPlugin> & {
      fetchCampaignFinance: jest.Mock;
    };

    const localRegistered: RegisteredPlugin = {
      name: 'test',
      instance: mockPlugin,
      status: 'active',
      loadedAt: new Date(),
    };

    const mockRegistry = {
      register: jest.fn(),
      unregister: jest.fn(),
      getActive: jest.fn().mockReturnValue(mockPlugin),
      registerLocal: jest.fn(),
      registerFederal: jest.fn(),
      getLocal: jest.fn().mockReturnValue(mockPlugin),
      replaceLocal: jest.fn().mockResolvedValue(undefined),
      getFederal: jest.fn().mockReturnValue(undefined),
      getAll: jest.fn().mockReturnValue([localRegistered]),
      getStatePlugins: jest.fn().mockReturnValue([localRegistered]),
      getActiveName: jest.fn().mockReturnValue('test'),
      hasActive: jest.fn().mockReturnValue(true),
      getHealth: jest.fn(),
      getStatus: jest.fn(),
      onModuleDestroy: jest.fn(),
    };
    const mockLoader = {
      loadPlugin: jest.fn().mockResolvedValue(mockPlugin),
      buildPlugin: jest.fn().mockReturnValue(mockPlugin),
      loadFederalPlugin: jest.fn().mockResolvedValue(mockPlugin),
      unloadPlugin: jest.fn(),
    };

    const linker = {
      linkAll: jest.fn().mockResolvedValue({
        cvr2Resolved: 0,
        cvr2Skipped: 0,
        expenditureLinked: 0,
        independentExpenditureLinked: 0,
        inferredPositions: 0,
      }),
      ...opts.linker,
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        {
          provide: REGION_CACHE,
          useValue: {
            get: jest.fn(),
            set: jest.fn(),
            delete: jest.fn(),
            destroy: jest.fn(),
            keys: jest.fn().mockResolvedValue([]),
          },
        },
        RegionCacheService,
        { provide: PluginLoaderService, useValue: mockLoader },
        { provide: PluginRegistryService, useValue: mockRegistry },
        { provide: DbService, useValue: mockDb },
        { provide: PropositionFinanceLinkerService, useValue: linker },
        RegionSyncService,
        PropositionsSyncService,
        MeetingsSyncService,
        RepresentativesSyncService,
        CampaignFinanceSyncService,
        CivicsSyncService,
        RegionPluginService,
      ],
    }).compile();

    const svc = module.get<RegionSyncService>(RegionSyncService);
    await svc.onModuleInit();
    return { service: svc, linker, fetchCampaignFinance };
  }

  describe('post-sync linker hook', () => {
    it('runs the linker after a campaign-finance sync', async () => {
      const { service, linker } = await buildService();
      await service.syncAll([DataType.CAMPAIGN_FINANCE]);
      expect(linker.linkAll).toHaveBeenCalledTimes(1);
    });

    it('keeps the sync result successful when the linker throws', async () => {
      const { service, linker } = await buildService({
        linker: {
          linkAll: jest.fn().mockRejectedValue(new Error('linker boom')),
        },
      });

      const results = await service.syncAll([DataType.CAMPAIGN_FINANCE]);
      const cf = results.find((r) => r.dataType === DataType.CAMPAIGN_FINANCE);
      expect(cf?.errors).toEqual([]);
      expect(linker.linkAll).toHaveBeenCalled();
    });
  });
});

describe('normalizeCommitteeName (#908)', () => {
  it('strips chamber + "committee on" boilerplate to the core policy area', () => {
    expect(normalizeCommitteeName('Assembly Committee on Appropriations')).toBe(
      'appropriations',
    );
    expect(normalizeCommitteeName('Committee on Public Safety')).toBe(
      'public safety',
    );
    expect(normalizeCommitteeName('Senate Judiciary')).toBe('judiciary');
    expect(
      normalizeCommitteeName('Select Committee on Youth Mental Health'),
    ).toBe('youth mental health');
  });

  it('is symmetric — verbose extracted name and short canonical name normalize equal', () => {
    expect(normalizeCommitteeName('Assembly Committee on Appropriations')).toBe(
      normalizeCommitteeName('Appropriations'),
    );
    expect(
      normalizeCommitteeName('Committee on Governmental Organization'),
    ).toBe(normalizeCommitteeName('Governmental Organization'));
  });

  it('leaves boilerplate-free names essentially unchanged (lowercased)', () => {
    expect(
      normalizeCommitteeName('Environmental Safety and Toxic Materials'),
    ).toBe('environmental safety and toxic materials');
  });

  it('returns empty string for boilerplate-only input (never aliased)', () => {
    expect(normalizeCommitteeName('Committee')).toBe('');
    expect(normalizeCommitteeName('Assembly Committee')).toBe('');
  });
});
