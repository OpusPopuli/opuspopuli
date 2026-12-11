import { Test, TestingModule } from '@nestjs/testing';

import {
  RegionQueryService,
  ballotOrder,
  calendarDay,
  groupIntoBallots,
  meetingsSourceOf,
  publicCommentLanguageOf,
  recentElectionDays,
} from './region-query.service';
import { encodeCached, RegionCacheService } from './region-cache.service';
import { REGION_CACHE } from './region.tokens';
import { DbService, Prisma } from '@opuspopuli/relationaldb-provider';
import {
  createMockDbService,
  type MockDbClient,
} from '@opuspopuli/relationaldb-provider/testing';
import { BillLifecycle } from './models/bill.model';
import { SearchResultType } from './models/region-search.model';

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

describe('RegionQueryService — caching', () => {
  let service: RegionQueryService;
  let mockDb: MockDbClient;
  let mockCache: ReturnType<typeof createMockCache>;

  beforeEach(async () => {
    mockDb = createMockDbService();
    mockCache = createMockCache();

    mockDb.proposition.findMany.mockResolvedValue([]);
    mockDb.proposition.count.mockResolvedValue(0);
    mockDb.meeting.findMany.mockResolvedValue([]);
    mockDb.meeting.count.mockResolvedValue(0);
    mockDb.representative.findMany.mockResolvedValue([]);
    mockDb.representative.count.mockResolvedValue(0);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        { provide: REGION_CACHE, useValue: mockCache },
        RegionCacheService,
        { provide: DbService, useValue: mockDb },
        RegionQueryService,
      ],
    }).compile();

    service = module.get<RegionQueryService>(RegionQueryService);
  });

  it('should return cached propositions on cache hit', async () => {
    const cachedData = {
      items: [{ id: 'cached-1', title: 'Cached Prop' }],
      total: 1,
      hasMore: false,
    };
    mockCache.get.mockResolvedValueOnce(encodeCached(cachedData));

    const result = await service.getPropositions(0, 10);

    expect(result).toEqual(cachedData);
    expect(mockDb.proposition.findMany).not.toHaveBeenCalled();
    expect(mockDb.proposition.count).not.toHaveBeenCalled();
  });

  it('should cache propositions on cache miss', async () => {
    mockDb.proposition.findMany.mockResolvedValueOnce([
      {
        id: 'prop-1',
        externalId: 'ext-1',
        title: 'Prop 1',
        summary: 'Sum',
        fullText: null,
        embeddingModel: null,
        embeddingSourceHash: null,
        // #1279: the text version an analysis was generated against, and
        // the Postgres-maintained hash of the current text.
        fullTextHash: null,
        analysisSourceTextHash: null,
        analysisConfigHash: null,
        embeddingModelDigest: null,
        analysisFailureReason: null,
        analysisFailedAt: null,
        status: 'pending',
        electionDate: null,
        sourceUrl: null,
        analysisSummary: null,
        keyProvisions: null,
        fiscalImpact: null,
        yesOutcome: null,
        noOutcome: null,
        existingVsProposed: null,
        analysisSections: null,
        analysisClaims: null,
        analysisSource: null,
        analysisPromptHash: null,
        analysisPromptVersion: null,
        analysisLlmModel: null,
        analysisLlmDigest: null,
        analysisGeneratedAt: null,
        lifecycleStageId: null,
        regionPluginName: 'california',
        pipelineExecutionId: null,
        manifestId: null,
        manifestVersion: null,
        sourceVersionId: null,
        deletedAt: null,
        createdAt: new Date('2024-01-01'),
        updatedAt: new Date('2024-01-01'),
      },
    ]);
    mockDb.proposition.count.mockResolvedValueOnce(1);

    await service.getPropositions(0, 10);

    expect(mockCache.set).toHaveBeenCalledWith(
      'propositions:0:10:::',
      expect.any(String),
    );
  });

  it('should return cached meetings on cache hit', async () => {
    const cachedData = {
      items: [{ id: 'cached-m1', title: 'Cached Meeting' }],
      total: 1,
      hasMore: false,
    };
    mockCache.get.mockResolvedValueOnce(encodeCached(cachedData));

    const result = await service.getMeetings(0, 10);

    expect(result).toEqual(cachedData);
    expect(mockDb.meeting.findMany).not.toHaveBeenCalled();
  });

  it('should return cached representatives on cache hit', async () => {
    const cachedData = {
      items: [{ id: 'cached-r1', name: 'Cached Rep' }],
      total: 1,
      hasMore: false,
    };
    mockCache.get.mockResolvedValueOnce(encodeCached(cachedData));

    const result = await service.getRepresentatives(0, 10);

    expect(result).toEqual(cachedData);
    expect(mockDb.representative.findMany).not.toHaveBeenCalled();
  });

  it('should include chamber in representatives cache key', async () => {
    mockCache.get.mockResolvedValueOnce(undefined);
    mockDb.representative.findMany.mockResolvedValueOnce([]);
    mockDb.representative.count.mockResolvedValueOnce(0);

    await service.getRepresentatives(0, 10, 'Senate');

    expect(mockCache.set).toHaveBeenCalledWith(
      'representatives:0:10:Senate',
      expect.any(String),
    );
  });
});

describe('RegionQueryService — query methods', () => {
  let service: RegionQueryService;
  let mockDb: MockDbClient;
  let mockCache: ReturnType<typeof createMockCache>;

  beforeEach(async () => {
    mockDb = createMockDbService();
    mockCache = createMockCache();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        { provide: REGION_CACHE, useValue: mockCache },
        RegionCacheService,
        { provide: DbService, useValue: mockDb },
        RegionQueryService,
      ],
    }).compile();

    service = module.get<RegionQueryService>(RegionQueryService);
  });

  describe('getGovernmentNames (#1557)', () => {
    it("reads the names from the region's config", async () => {
      mockDb.regionPlugin.findUnique.mockResolvedValue({
        config: {
          countyBoard: {
            name: { en: 'County Commission' },
            member: { en: 'commissioner' },
          },
        },
      } as never);

      const names = await service.getGovernmentNames('state-one');

      expect(names.countyBoard?.member.en).toBe('commissioner');
    });

    it('leaves the names out, rather than fail regionInfo, when they cannot be read', async () => {
      mockDb.regionPlugin.findUnique.mockRejectedValue(new Error('db down'));

      await expect(service.getGovernmentNames('state-one')).resolves.toEqual({
        chambers: [],
        countyBoard: null,
      });
    });
  });

  describe('getPropositions', () => {
    it('should return paginated propositions', async () => {
      const mockItems = [
        {
          id: '1',
          externalId: 'prop-1',
          title: 'Prop 1',
          summary: 'Summary',
          status: 'pending',
          fullText: null,
          embeddingSourceHash: null,
          // #1279: the text version an analysis was generated against, and
          // the Postgres-maintained hash of the current text.
          fullTextHash: null,
          analysisSourceTextHash: null,
          analysisConfigHash: null,
          embeddingModelDigest: null,
          analysisFailureReason: null,
          analysisFailedAt: null,
          electionDate: null,
          sourceUrl: null,
          analysisSummary: null,
          keyProvisions: null,
          fiscalImpact: null,
          yesOutcome: null,
          noOutcome: null,
          existingVsProposed: null,
          analysisSections: null,
          analysisClaims: null,
          analysisSource: null,
          analysisPromptHash: null,
          analysisPromptVersion: null,
          analysisLlmModel: null,
          analysisLlmDigest: null,
          analysisGeneratedAt: null,
          lifecycleStageId: null,
          deletedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ];
      mockDb.proposition.findMany.mockResolvedValue(mockItems as never);
      mockDb.proposition.count.mockResolvedValue(1);

      const result = await service.getPropositions(0, 10);

      expect(result.items).toHaveLength(1);
      expect(result.total).toBe(1);
      expect(result.hasMore).toBe(false);
    });

    it('should indicate hasMore when more items exist', async () => {
      const mockItems = Array.from({ length: 11 }, (_, i) => ({
        id: String(i),
        externalId: `prop-${i}`,
        title: `Prop ${i}`,
        summary: 'Summary',
        status: 'pending',
        fullText: null,
        embeddingModel: null,
        embeddingSourceHash: null,
        // #1279: the text version an analysis was generated against, and
        // the Postgres-maintained hash of the current text.
        fullTextHash: null,
        analysisSourceTextHash: null,
        analysisConfigHash: null,
        embeddingModelDigest: null,
        analysisFailureReason: null,
        analysisFailedAt: null,
        electionDate: null,
        sourceUrl: null,
        analysisSummary: null,
        keyProvisions: null,
        fiscalImpact: null,
        yesOutcome: null,
        noOutcome: null,
        existingVsProposed: null,
        analysisSections: null,
        analysisClaims: null,
        analysisSource: null,
        analysisPromptHash: null,
        analysisPromptVersion: null,
        analysisLlmModel: null,
        analysisLlmDigest: null,
        analysisGeneratedAt: null,
        lifecycleStageId: null,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      }));
      mockDb.proposition.findMany.mockResolvedValue(mockItems as never);
      mockDb.proposition.count.mockResolvedValue(15);

      const result = await service.getPropositions(0, 10);

      expect(result.items).toHaveLength(10);
      expect(result.hasMore).toBe(true);
    });
    it('filters on the jurisdiction discriminator when asked (#1202)', async () => {
      // The column has been written since the 2026-09-07 migration but was
      // never queryable, so twelve ingested Sonoma measures were
      // unreachable and county surfaces had to say "in the data, not yet
      // listed".
      mockDb.proposition.findMany.mockResolvedValue([] as never);
      mockDb.proposition.count.mockResolvedValue(0);

      await service.getPropositions(
        0,
        10,
        undefined,
        undefined,
        undefined,
        'california-sonoma',
      );

      expect(mockDb.proposition.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            regionPluginName: 'california-sonoma',
            deletedAt: null,
          }),
        }),
      );
    });

    it('does not constrain the jurisdiction when none is given', async () => {
      mockDb.proposition.findMany.mockResolvedValue([] as never);
      mockDb.proposition.count.mockResolvedValue(0);

      await service.getPropositions(0, 10);

      expect(mockDb.proposition.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.not.objectContaining({
            regionPluginName: expect.anything(),
          }),
        }),
      );
    });
  });

  describe('getProposition', () => {
    it('loads the same receipt source on the list path as on detail (#1450)', async () => {
      mockDb.proposition.findMany.mockResolvedValue([] as never);
      mockDb.proposition.count.mockResolvedValue(0 as never);
      await service.getPropositions(0, 10);
      expect(mockDb.proposition.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          include: {
            sourceVersion: { select: { sourceUrl: true, fetchedAt: true } },
          },
        }),
      );
    });

    it('should return a single non-deleted proposition by ID', async () => {
      const mockProp = { id: '1', title: 'Test Prop' };
      mockDb.proposition.findFirst.mockResolvedValue(mockProp as never);

      const result = await service.getProposition('1');

      expect(result).toEqual(mockProp);
      // deletedAt filter added with #1153 — soft-deleted propositions must
      // not stay reachable by direct link.
      expect(mockDb.proposition.findFirst).toHaveBeenCalledWith({
        where: { id: '1', deletedAt: null },
        // The receipt's source (#1450) — its URL and date, never the bytes.
        include: {
          sourceVersion: { select: { sourceUrl: true, fetchedAt: true } },
        },
      });
    });

    it('should return null when not found', async () => {
      mockDb.proposition.findFirst.mockResolvedValue(null);

      const result = await service.getProposition('nonexistent');

      expect(result).toBeNull();
    });
  });

  describe('getMeetings', () => {
    it('should return paginated meetings', async () => {
      const mockItems = [
        {
          id: '1',
          externalId: 'meeting-1',
          title: 'Meeting 1',
          body: 'Council',
          scheduledAt: new Date(),
          location: null,
          agendaUrl: null,
          videoUrl: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          deletedAt: null,
        },
      ];
      mockDb.meeting.findMany.mockResolvedValue(mockItems as never);
      mockDb.meeting.count.mockResolvedValue(1);

      const result = await service.getMeetings(0, 10);

      expect(result.items).toHaveLength(1);
      expect(result.total).toBe(1);
      expect(result.hasMore).toBe(false);
    });

    it('narrows to a body when one is given (#1201)', async () => {
      // The interim jurisdiction discriminator. Without it a caller wanting
      // county business had to filter a date-ordered page after the fact,
      // so a burst of legislative meetings could push every board meeting
      // out of the window and empty a county surface.
      mockDb.meeting.findMany.mockResolvedValue([] as never);
      mockDb.meeting.count.mockResolvedValue(0);

      await service.getMeetings(0, 10, 'Board of Supervisors');

      expect(mockDb.meeting.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { body: 'Board of Supervisors' } }),
      );
      // Counted through the same filter, or total describes a different
      // population than items.
      expect(mockDb.meeting.count).toHaveBeenCalledWith({
        where: { body: 'Board of Supervisors' },
      });
    });

    it('leaves the query unfiltered when no body is given', async () => {
      mockDb.meeting.findMany.mockResolvedValue([] as never);
      mockDb.meeting.count.mockResolvedValue(0);

      await service.getMeetings(0, 10);

      expect(mockDb.meeting.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: {} }),
      );
    });
  });

  describe('getMeeting', () => {
    it('should return a single meeting by ID', async () => {
      const mockMeeting = { id: '1', title: 'Test Meeting' };
      mockDb.meeting.findUnique.mockResolvedValue(mockMeeting as never);

      const result = await service.getMeeting('1');

      expect(result).toEqual(mockMeeting);
    });

    it('should return null when not found', async () => {
      mockDb.meeting.findUnique.mockResolvedValue(null);

      const result = await service.getMeeting('nonexistent');

      expect(result).toBeNull();
    });
  });

  describe('getRepresentatives', () => {
    it('should return paginated representatives', async () => {
      const mockItems = [
        {
          id: '1',
          externalId: 'rep-1',
          name: 'John Doe',
          chamber: 'Senate',
          district: 'D1',
          party: 'Independent',
          photoUrl: null,
          contactInfo: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          deletedAt: null,
        },
      ];
      mockDb.representative.findMany.mockResolvedValue(mockItems as never);
      mockDb.representative.count.mockResolvedValue(1);

      const result = await service.getRepresentatives(0, 10);

      expect(result.items).toHaveLength(1);
      expect(result.total).toBe(1);
      expect(result.hasMore).toBe(false);
    });

    it('should filter by chamber when provided', async () => {
      mockDb.representative.findMany.mockResolvedValue([]);
      mockDb.representative.count.mockResolvedValue(0);

      await service.getRepresentatives(0, 10, 'Senate');

      expect(mockDb.representative.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { chamber: 'Senate' },
        }),
      );
    });
  });

  describe('getRepresentative', () => {
    it('should return a single representative by ID', async () => {
      const mockRep = { id: '1', name: 'John Doe' };
      mockDb.representative.findUnique.mockResolvedValue(mockRep as never);

      const result = await service.getRepresentative('1');

      expect(result).toEqual(mockRep);
    });
  });

  describe('getRepresentativesByDistricts', () => {
    it('should return empty array when no districts provided', async () => {
      mockDb.representative.findMany.mockClear();

      const result = await service.getRepresentativesByDistricts();

      expect(result).toEqual([]);
      expect(mockDb.representative.findMany).not.toHaveBeenCalled();
    });

    it('matches BOTH padded and unpadded district forms for both chambers', async () => {
      mockDb.representative.findMany.mockResolvedValue([]);

      await service.getRepresentativesByDistricts(
        undefined,
        'State Senate District 5',
        'Assembly District 12',
      );

      expect(mockDb.representative.findMany).toHaveBeenCalledWith({
        where: {
          OR: [
            { chamber: 'Assembly', district: '12' },
            { chamber: 'Assembly', district: '12' },
            { chamber: 'Senate', district: '05' },
            { chamber: 'Senate', district: '5' },
          ],
        },
        orderBy: [{ chamber: 'asc' }, { lastName: 'asc' }],
      });
    });

    it('emits both "02" and "2" for a single-digit Senate district', async () => {
      mockDb.representative.findMany.mockResolvedValue([]);

      await service.getRepresentativesByDistricts(
        undefined,
        'State Senate District 2',
        undefined,
      );

      expect(mockDb.representative.findMany).toHaveBeenCalledWith({
        where: {
          OR: [
            { chamber: 'Senate', district: '02' },
            { chamber: 'Senate', district: '2' },
          ],
        },
        orderBy: [{ chamber: 'asc' }, { lastName: 'asc' }],
      });
    });

    it('emits unpadded "12" for an Assembly two-digit district', async () => {
      mockDb.representative.findMany.mockResolvedValue([]);

      await service.getRepresentativesByDistricts(
        undefined,
        undefined,
        'Assembly District 12',
      );

      expect(mockDb.representative.findMany).toHaveBeenCalledWith({
        where: {
          OR: [
            { chamber: 'Assembly', district: '12' },
            { chamber: 'Assembly', district: '12' },
          ],
        },
        orderBy: [{ chamber: 'asc' }, { lastName: 'asc' }],
      });
    });

    it('should return matching representatives from db', async () => {
      const mockReps = [
        {
          id: '1',
          externalId: 'rep-1',
          name: 'Jane Senator',
          chamber: 'Senate',
          district: '05',
          party: 'Democratic',
          photoUrl: null,
          contactInfo: null,
          bio: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          deletedAt: null,
        },
      ];
      mockDb.representative.findMany.mockResolvedValue(mockReps as never);

      const result = await service.getRepresentativesByDistricts(
        undefined,
        'State Senate District 5',
        undefined,
      );

      expect(result).toEqual(mockReps);
    });
  });

  describe('getRepresentativeActivityStats', () => {
    it('returns zero counts when the rep does not exist', async () => {
      mockDb.representative.findUnique.mockResolvedValue(null);

      const result = await service.getRepresentativeActivityStats(
        'missing',
        90,
      );

      expect(result).toEqual({
        presentSessionDays: 0,
        totalSessionDays: 0,
        absenceDays: 0,
        amendments: 0,
        committeeHearings: 0,
        committeeReports: 0,
        resolutions: 0,
        votes: 0,
        speeches: 0,
      });
    });

    it('aggregates groupBy + distinct-day queries into typed counters', async () => {
      mockDb.representative.findUnique.mockResolvedValue({
        chamber: 'Assembly',
      } as never);
      mockDb.legislativeAction.groupBy.mockResolvedValue([
        { actionType: 'amendment', _count: { _all: 7 } },
        { actionType: 'committee_hearing', _count: { _all: 3 } },
        { actionType: 'committee_report', _count: { _all: 12 } },
        { actionType: 'resolution', _count: { _all: 1 } },
      ] as never);
      (mockDb.legislativeAction.findMany as jest.Mock).mockImplementation(
        (args: { where?: Record<string, unknown> }) => {
          if (args.where?.position === 'yes') {
            return Promise.resolve(
              Array.from({ length: 18 }, (_, i) => ({
                date: new Date(2026, 3, i + 1),
              })),
            );
          }
          if (args.where?.position === 'absent') {
            return Promise.resolve([{ date: new Date('2026-04-15') }]);
          }
          return Promise.resolve(
            Array.from({ length: 22 }, (_, i) => ({
              date: new Date(2026, 3, i + 1),
            })),
          );
        },
      );

      const result = await service.getRepresentativeActivityStats('rep-1', 90);

      expect(result.presentSessionDays).toBe(18);
      expect(result.totalSessionDays).toBe(22);
      expect(result.absenceDays).toBe(1);
      expect(result.amendments).toBe(7);
      expect(result.committeeHearings).toBe(3);
      expect(result.committeeReports).toBe(12);
      expect(result.resolutions).toBe(1);
    });
  });

  describe('getRepresentativeActivity', () => {
    it('paginates + filters out presence:yes by default', async () => {
      mockDb.legislativeAction.findMany.mockResolvedValue([
        {
          id: 'la-1',
          externalId: 'ext-1',
          body: 'Assembly',
          date: new Date('2026-04-28'),
          actionType: 'amendment',
          position: null,
          text: 'Amendment text',
          passageStart: 100,
          passageEnd: 200,
          rawSubject: 'AB 1897',
          representativeId: 'rep-1',
          propositionId: null,
          committeeId: 'cmt-1',
          minutesId: 'min-1',
          minutes: { externalId: 'meet-1' },
        },
      ] as never);
      mockDb.legislativeAction.count.mockResolvedValue(1);

      const result = await service.getRepresentativeActivity({
        representativeId: 'rep-1',
        skip: 0,
        take: 10,
      });

      expect(result.total).toBe(1);
      expect(result.hasMore).toBe(false);
      expect(result.items[0].minutesExternalId).toBe('meet-1');
      const findManyCall = mockDb.legislativeAction.findMany.mock
        .calls[0][0] as {
        where: Record<string, unknown>;
      };
      expect(findManyCall.where.NOT).toBeDefined();
    });

    it('forwards explicit actionTypes when provided', async () => {
      mockDb.legislativeAction.findMany.mockResolvedValue([] as never);
      mockDb.legislativeAction.count.mockResolvedValue(0);

      await service.getRepresentativeActivity({
        representativeId: 'rep-1',
        actionTypes: ['committee_hearing'],
      });

      const findManyCall = mockDb.legislativeAction.findMany.mock
        .calls[0][0] as {
        where: Record<string, unknown>;
      };
      expect(findManyCall.where.actionType).toEqual({
        in: ['committee_hearing'],
      });
    });

    it('hasMore=true when results exceed take', async () => {
      mockDb.legislativeAction.findMany.mockResolvedValue(
        Array.from({ length: 11 }, (_, i) => ({
          id: `la-${i}`,
          externalId: `ext-${i}`,
          body: 'Assembly',
          date: new Date('2026-04-28'),
          actionType: 'amendment',
          position: null,
          text: null,
          passageStart: null,
          passageEnd: null,
          rawSubject: null,
          representativeId: 'rep-1',
          propositionId: null,
          committeeId: null,
          minutesId: 'min-1',
          minutes: { externalId: 'meet-1' },
        })) as never,
      );
      mockDb.legislativeAction.count.mockResolvedValue(50);

      const result = await service.getRepresentativeActivity({
        representativeId: 'rep-1',
        take: 10,
      });

      expect(result.items).toHaveLength(10);
      expect(result.hasMore).toBe(true);
    });
  });

  describe('getMinutesPassage', () => {
    it('returns null when the action does not exist', async () => {
      mockDb.legislativeAction.findUnique.mockResolvedValue(null);
      const result = await service.getMinutesPassage('missing');
      expect(result).toBeNull();
    });

    it('returns null when the parent Minutes has no rawText', async () => {
      mockDb.legislativeAction.findUnique.mockResolvedValue({
        id: 'la-1',
        passageStart: 0,
        passageEnd: 10,
        minutes: { rawText: null },
      } as never);
      const result = await service.getMinutesPassage('la-1');
      expect(result).toBeNull();
    });

    it('slices passageText, caps at 1kB, and snaps context window', async () => {
      const rawText =
        'Lots of preceding context. ' +
        'PASSAGE_BEGIN here is the action body PASSAGE_END ' +
        'And then trailing context that flows on for some chars.';
      const start = rawText.indexOf('PASSAGE_BEGIN');
      const end = rawText.indexOf('PASSAGE_END') + 'PASSAGE_END'.length;

      mockDb.legislativeAction.findUnique.mockResolvedValue({
        id: 'la-1',
        passageStart: start,
        passageEnd: end,
        minutes: {
          externalId: 'meet-1',
          body: 'Assembly',
          date: new Date('2026-04-28'),
          sourceUrl: 'https://example/journal.pdf',
          rawText,
        },
      } as never);

      const result = await service.getMinutesPassage('la-1');
      expect(result).not.toBeNull();
      expect(result?.passageText).toContain('PASSAGE_BEGIN');
      expect(result?.passageText).toContain('PASSAGE_END');
      expect(result?.minutesExternalId).toBe('meet-1');
      expect(result?.sectionContext).toContain('preceding context');
    });
  });

  describe('getCommitteeActivityStats', () => {
    it('aggregates groupBy + distinct propositionIds', async () => {
      mockDb.legislativeAction.groupBy.mockResolvedValue([
        { actionType: 'committee_hearing', _count: { _all: 7 } },
        { actionType: 'committee_report', _count: { _all: 43 } },
        { actionType: 'amendment', _count: { _all: 41 } },
      ] as never);
      mockDb.legislativeAction.findMany.mockResolvedValue([
        { propositionId: 'p1' },
        { propositionId: 'p2' },
        { propositionId: 'p3' },
      ] as never);

      const result = await service.getCommitteeActivityStats('cmt-1', 90);

      expect(result.hearings).toBe(7);
      expect(result.reports).toBe(43);
      expect(result.amendments).toBe(41);
      expect(result.distinctBills).toBe(3);
    });
  });

  describe('getCommitteeActivity', () => {
    it('returns paginated feed scoped by committeeId', async () => {
      mockDb.legislativeAction.findMany.mockResolvedValue([
        {
          id: 'la-1',
          externalId: 'ext-1',
          body: 'Assembly',
          date: new Date('2026-04-28'),
          actionType: 'committee_report',
          position: null,
          text: 'Do pass.',
          passageStart: 100,
          passageEnd: 110,
          rawSubject: 'AB 1897',
          representativeId: null,
          propositionId: null,
          committeeId: 'cmt-1',
          minutesId: 'min-1',
          minutes: { externalId: 'meet-1' },
        },
      ] as never);
      mockDb.legislativeAction.count.mockResolvedValue(1);

      const result = await service.getCommitteeActivity({
        committeeId: 'cmt-1',
      });

      expect(result.total).toBe(1);
      expect(result.items[0].committeeId).toBe('cmt-1');
      expect(result.items[0].minutesExternalId).toBe('meet-1');
    });

    it('forwards actionTypes filter to Prisma', async () => {
      mockDb.legislativeAction.findMany.mockResolvedValue([] as never);
      mockDb.legislativeAction.count.mockResolvedValue(0);

      await service.getCommitteeActivity({
        committeeId: 'cmt-1',
        actionTypes: ['committee_hearing'],
      });

      const findManyCall = mockDb.legislativeAction.findMany.mock
        .calls[0][0] as {
        where: Record<string, unknown>;
      };
      expect(findManyCall.where.actionType).toEqual({
        in: ['committee_hearing'],
      });
    });
  });

  describe('getBillActivity (#666)', () => {
    it('returns paginated feed scoped by billId', async () => {
      mockDb.legislativeAction.findMany.mockResolvedValue([
        {
          id: 'la-1',
          externalId: 'ext-1',
          body: 'Assembly',
          date: new Date('2026-04-28'),
          actionType: 'engrossment',
          position: null,
          text: 'Ordered to the Senate.',
          passageStart: 100,
          passageEnd: 124,
          rawSubject: 'AB 1897',
          representativeId: null,
          propositionId: null,
          billId: 'bill-ab1897',
          committeeId: null,
          minutesId: 'min-1',
          minutes: { externalId: 'weekly-2026-04-28' },
        },
      ] as never);
      mockDb.legislativeAction.count.mockResolvedValue(1);

      const result = await service.getBillActivity({ billId: 'bill-ab1897' });

      expect(result.total).toBe(1);
      expect(result.items[0].billId).toBe('bill-ab1897');
      expect(result.items[0].minutesExternalId).toBe('weekly-2026-04-28');
    });

    it('scopes the Prisma where clause by billId', async () => {
      mockDb.legislativeAction.findMany.mockResolvedValue([] as never);
      mockDb.legislativeAction.count.mockResolvedValue(0);

      await service.getBillActivity({
        billId: 'bill-ab1897',
        actionTypes: ['engrossment', 'enrollment'],
      });

      const findManyCall = mockDb.legislativeAction.findMany.mock
        .calls[0][0] as {
        where: Record<string, unknown>;
      };
      expect(findManyCall.where.billId).toBe('bill-ab1897');
      expect(findManyCall.where.actionType).toEqual({
        in: ['engrossment', 'enrollment'],
      });
    });
  });

  describe('getCommittees', () => {
    it('should return paginated committees', async () => {
      const mockItems = [
        {
          id: '1',
          externalId: 'comm-1',
          name: 'Test Committee',
          type: 'pac',
          candidateName: null,
          candidateOffice: null,
          propositionId: null,
          representativeId: null,
          party: null,
          status: 'active',
          sourceSystem: 'cal-access',
          sourceUrl: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          deletedAt: null,
        },
      ];
      mockDb.committee.findMany.mockResolvedValue(mockItems);
      mockDb.committee.count.mockResolvedValue(1);

      const result = await service.getCommittees(0, 10);

      expect(result.items).toHaveLength(1);
      expect(result.total).toBe(1);
      expect(result.hasMore).toBe(false);
      expect(result.items[0].candidateName).toBeUndefined();
      expect(result.items[0].sourceUrl).toBeUndefined();
    });

    it('should filter by sourceSystem when provided', async () => {
      mockDb.committee.findMany.mockResolvedValue([]);
      mockDb.committee.count.mockResolvedValue(0);

      await service.getCommittees(0, 10, 'cal-access');

      expect(mockDb.committee.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { sourceSystem: 'cal-access' },
        }),
      );
    });

    it('should indicate hasMore when more items exist', async () => {
      const mockItems = Array.from({ length: 11 }, (_, i) => ({
        id: String(i),
        externalId: `comm-${i}`,
        name: `Committee ${i}`,
        type: 'pac',
        candidateName: null,
        candidateOffice: null,
        propositionId: null,
        representativeId: null,
        party: null,
        status: 'active',
        sourceSystem: 'cal-access',
        sourceUrl: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        deletedAt: null,
      }));
      mockDb.committee.findMany.mockResolvedValue(mockItems);
      mockDb.committee.count.mockResolvedValue(15);

      const result = await service.getCommittees(0, 10);

      expect(result.items).toHaveLength(10);
      expect(result.hasMore).toBe(true);
    });
  });

  describe('getCommittee', () => {
    it('should return a single committee by ID', async () => {
      const mockComm = { id: '1', name: 'Test Committee' };
      mockDb.committee.findUnique.mockResolvedValue(mockComm as never);

      const result = await service.getCommittee('1');

      expect(result).toEqual(mockComm);
      expect(mockDb.committee.findUnique).toHaveBeenCalledWith({
        where: { id: '1' },
      });
    });

    it('should return null if committee not found', async () => {
      mockDb.committee.findUnique.mockResolvedValue(null);

      const result = await service.getCommittee('nonexistent');

      expect(result).toBeNull();
    });
  });

  describe('getContributions', () => {
    it('should return paginated contributions with Decimal-to-number conversion', async () => {
      const mockItems = [
        {
          id: '1',
          externalId: 'contrib-1',
          committeeId: 'comm-1',
          donorName: 'Jane Smith',
          donorType: 'individual',
          donorEmployer: 'Acme Corp',
          donorOccupation: 'Engineer',
          donorCity: null,
          donorState: null,
          donorZip: '95814-1234',
          amount: new Prisma.Decimal(500),
          date: new Date(),
          electionType: null,
          contributionType: null,
          sourceSystem: 'cal-access',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ];
      mockDb.contribution.findMany.mockResolvedValue(mockItems as never);
      mockDb.contribution.count.mockResolvedValue(1);

      const result = await service.getContributions(0, 10);

      expect(result.items).toHaveLength(1);
      expect(result.total).toBe(1);
      expect(result.hasMore).toBe(false);
      // Value, not just type: `typeof NaN === 'number'` passes a type-only
      // check, so this asserted nothing about the conversion (#991).
      expect(result.items[0].amount).toBe(500);
      expect(result.items[0].electionType).toBeUndefined();

      // Withheld from GraphQL (#980) — and stripped from the object, not just
      // left off the model, so nothing downstream can serialize them by
      // accident. The fixture carries real values so this cannot pass vacuously.
      const item = result.items[0] as unknown as Record<string, unknown>;
      expect('donorEmployer' in item).toBe(false);
      expect('donorOccupation' in item).toBe(false);
      expect('donorZip' in item).toBe(false);
    });

    it('should filter by committeeId and sourceSystem', async () => {
      mockDb.contribution.findMany.mockResolvedValue([]);
      mockDb.contribution.count.mockResolvedValue(0);

      await service.getContributions(0, 10, 'comm-1', 'cal-access');

      expect(mockDb.contribution.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { committeeId: 'comm-1', sourceSystem: 'cal-access' },
        }),
      );
    });

    it('excludes unattributed rows when no committee filter is given (#980)', async () => {
      mockDb.contribution.findMany.mockResolvedValue([]);
      mockDb.contribution.count.mockResolvedValue(0);

      await service.getContributions();

      // RCPT line items sit unattributed until the cover-page linker resolves
      // filingId -> recipient; they are staging, not public money-trail data.
      const expected = { where: { committeeId: { not: null } } };
      expect(mockDb.contribution.findMany).toHaveBeenCalledWith(
        expect.objectContaining(expected),
      );
      expect(mockDb.contribution.count).toHaveBeenCalledWith(expected);
    });
  });

  describe('getContribution', () => {
    it('should return a single contribution by ID', async () => {
      const mockContrib = { id: '1', donorName: 'Jane Smith' };
      mockDb.contribution.findFirst.mockResolvedValue(mockContrib as never);

      const result = await service.getContribution('1');

      expect(result).toEqual(mockContrib);
      // findFirst (not findUnique) so it can also require a resolved committee —
      // unattributed RCPT staging rows are treated as not-found for GraphQL (#980).
      expect(mockDb.contribution.findFirst).toHaveBeenCalledWith({
        where: { id: '1', committeeId: { not: null } },
      });
    });

    it('should return null if contribution not found', async () => {
      mockDb.contribution.findFirst.mockResolvedValue(null);

      const result = await service.getContribution('nonexistent');

      expect(result).toBeNull();
    });
  });

  describe('getExpenditures', () => {
    it('should return paginated expenditures with Decimal-to-number conversion', async () => {
      const mockItems = [
        {
          id: '1',
          externalId: 'exp-1',
          committeeId: 'comm-1',
          payeeName: 'Ad Agency Inc',
          amount: new Prisma.Decimal(1500),
          date: new Date(),
          purposeDescription: null,
          expenditureCode: null,
          candidateName: null,
          propositionTitle: null,
          supportOrOppose: null,
          sourceSystem: 'cal-access',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ];
      mockDb.expenditure.findMany.mockResolvedValue(mockItems as never);
      mockDb.expenditure.count.mockResolvedValue(1);

      const result = await service.getExpenditures(0, 10);

      expect(result.items).toHaveLength(1);
      expect(result.total).toBe(1);
      expect(result.hasMore).toBe(false);
      // Value, not just type: `typeof NaN === 'number'`, so a
      // type-only check asserted nothing about the conversion (#991).
      expect(result.items[0].amount).toBe(1500);
      expect(result.items[0].purposeDescription).toBeUndefined();
      expect(result.items[0].supportOrOppose).toBeUndefined();
    });

    it('should filter by committeeId and sourceSystem', async () => {
      mockDb.expenditure.findMany.mockResolvedValue([]);
      mockDb.expenditure.count.mockResolvedValue(0);

      await service.getExpenditures(0, 10, 'comm-1', 'cal-access');

      expect(mockDb.expenditure.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            committeeId: 'comm-1',
            sourceSystem: 'cal-access',
            // #1367: payments made only — see the schedule test below.
            scheduleCode: { in: ['E', 'F450P5', 'F461P5', 'F465P3'] },
          },
        }),
      );
    });

    it('lists only payments made, excluding memo schedules (#1367)', async () => {
      mockDb.expenditure.findMany.mockResolvedValue([]);
      mockDb.expenditure.count.mockResolvedValue(0);

      await service.getExpenditures();

      // Per `cal_format_201.pdf`: `D` is a "Summary of Expenditures" and ALL
      // Schedule `G` entries are "sub-itemizations for items that appear on
      // the 460's Schedule E or Schedule F". Listing them beside a total that
      // excludes them lets a reader sum the page and miss the figure.
      expect(mockDb.expenditure.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            scheduleCode: { in: ['E', 'F450P5', 'F461P5', 'F465P3'] },
          }),
        }),
      );
    });

    it('sorts undated rows LAST, with a unique tiebreaker (#991)', async () => {
      mockDb.expenditure.findMany.mockResolvedValue([]);
      mockDb.expenditure.count.mockResolvedValue(0);

      await service.getExpenditures();

      // Three separate failures are pinned here, none of which any other
      // assertion in this file would catch:
      //
      // 1. Without `nulls: 'last'`, Postgres sorts NULLS FIRST on DESC and
      //    page one of the public listing is 5.2M undated rows — the most
      //    recent spending becomes unreachable.
      // 2. The exact shape must match `expenditures_date_desc_amount_idx`
      //    (date DESC NULLS LAST, amount DESC, id). Measured: with no
      //    matching index this query is a 1065 ms seq scan, not 0.19 ms.
      // 3. Without a unique final key, offset pagination over 5.2M rows
      //    sharing date = NULL is not reproducible — the same row appears on
      //    two pages and others are never shown.
      expect(mockDb.expenditure.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: [
            { date: { sort: 'desc', nulls: 'last' } },
            { amount: 'desc' },
            { id: 'asc' },
          ],
        }),
      );
    });

    it('passes a null date and payee through as undefined, not null (#991)', async () => {
      // Both columns are nullable now, and every other fixture in this file
      // populates both — so this boundary coercion was never executed.
      mockDb.expenditure.findMany.mockResolvedValue([
        {
          id: '1',
          externalId: 'exp-undated',
          committeeId: 'comm-1',
          payeeName: null,
          // `toString`, not `toNumber`: the mapping uses `Number(amount)`,
          // which goes through toString on a real Prisma.Decimal. A stub with
          // only `toNumber` yields NaN — and `typeof NaN === 'number'`, which
          // is why the sibling fixture's type-only assertion never caught it.
          amount: new Prisma.Decimal(2500),
          date: null,
          purposeDescription: null,
          expenditureCode: null,
          candidateName: null,
          propositionTitle: null,
          supportOrOppose: null,
          sourceSystem: 'cal-access',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ] as never);
      mockDb.expenditure.count.mockResolvedValue(1);

      const result = await service.getExpenditures(0, 10);

      expect(result.items).toHaveLength(1);
      // The money is kept — that is the whole point of admitting the row.
      expect(result.items[0].amount).toBe(2500);
      expect(result.items[0].date).toBeUndefined();
      expect(result.items[0].payeeName).toBeUndefined();
    });
    it('excludes unattributed rows when no committee filter is given (#980)', async () => {
      mockDb.expenditure.findMany.mockResolvedValue([]);
      mockDb.expenditure.count.mockResolvedValue(0);

      await service.getExpenditures();

      const expected = {
        where: {
          committeeId: { not: null },
          scheduleCode: { in: ['E', 'F450P5', 'F461P5', 'F465P3'] },
        },
      };
      expect(mockDb.expenditure.findMany).toHaveBeenCalledWith(
        expect.objectContaining(expected),
      );
      // The count must share the predicate, or pagination claims a total the
      // list cannot reach.
      expect(mockDb.expenditure.count).toHaveBeenCalledWith(expected);
    });
  });

  describe('getExpenditure', () => {
    it('should return a single expenditure by ID', async () => {
      const mockExp = { id: '1', payeeName: 'Ad Agency Inc' };
      mockDb.expenditure.findFirst.mockResolvedValue(mockExp as never);

      const result = await service.getExpenditure('1');

      expect(result).toEqual(mockExp);
      // Same as getContribution: unattributed EXPN staging rows read as not-found (#980).
      expect(mockDb.expenditure.findFirst).toHaveBeenCalledWith({
        where: { id: '1', committeeId: { not: null } },
      });
    });

    it('should return null if expenditure not found', async () => {
      mockDb.expenditure.findFirst.mockResolvedValue(null);

      const result = await service.getExpenditure('nonexistent');

      expect(result).toBeNull();
    });
  });

  describe('getIndependentExpenditures', () => {
    it('should return paginated independent expenditures with Decimal-to-number conversion', async () => {
      const mockItems = [
        {
          id: '1',
          externalId: 'ie-1',
          committeeId: 'comm-1',
          committeeName: 'Test IE Committee',
          candidateName: null,
          propositionTitle: null,
          supportOrOppose: 'support',
          amount: new Prisma.Decimal(25000),
          date: new Date(),
          electionDate: null,
          description: null,
          sourceSystem: 'cal-access',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ];
      mockDb.independentExpenditure.findMany.mockResolvedValue(
        mockItems as never,
      );
      mockDb.independentExpenditure.count.mockResolvedValue(1);

      const result = await service.getIndependentExpenditures(0, 10);

      expect(result.items).toHaveLength(1);
      expect(result.total).toBe(1);
      expect(result.hasMore).toBe(false);
      // Value, not just type: `typeof NaN === 'number'`, so a
      // type-only check asserted nothing about the conversion (#991).
      expect(result.items[0].amount).toBe(25000);
      expect(result.items[0].candidateName).toBeUndefined();
      expect(result.items[0].description).toBeUndefined();
      expect(result.items[0].supportOrOppose).toBe('support');
    });

    it('should filter by committeeId, supportOrOppose, and sourceSystem', async () => {
      mockDb.independentExpenditure.findMany.mockResolvedValue([]);
      mockDb.independentExpenditure.count.mockResolvedValue(0);

      await service.getIndependentExpenditures(
        0,
        10,
        'comm-1',
        'support',
        'cal-access',
      );

      expect(mockDb.independentExpenditure.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            committeeId: 'comm-1',
            supportOrOppose: 'support',
            sourceSystem: 'cal-access',
          },
        }),
      );
    });
  });

  describe('getIndependentExpenditure', () => {
    it('should return a single independent expenditure by ID', async () => {
      const mockIE = { id: '1', committeeName: 'Test IE Committee' };
      mockDb.independentExpenditure.findFirst.mockResolvedValue(
        mockIE as never,
      );

      const result = await service.getIndependentExpenditure('1');

      expect(result).toEqual(mockIE);
      // findFirst (not findUnique) so it can also require a resolved committee —
      // unresolved S496 staging rows are treated as not-found for GraphQL (#955).
      expect(mockDb.independentExpenditure.findFirst).toHaveBeenCalledWith({
        where: { id: '1', committeeId: { not: null } },
      });
    });

    it('should return null if independent expenditure not found', async () => {
      mockDb.independentExpenditure.findFirst.mockResolvedValue(null);

      const result = await service.getIndependentExpenditure('nonexistent');

      expect(result).toBeNull();
    });
  });

  describe('getPropositionFunding', () => {
    it('delegates to the funding service when available', async () => {
      const mockFunding = {
        getFunding: jest.fn().mockResolvedValue({
          propositionId: 'prop-1',
          asOf: new Date(),
          support: {
            totalRaised: 0,
            totalSpent: 0,
            donorCount: 0,
            committeeCount: 0,
            topDonors: [],
            primaryCommittees: [],
          },
          oppose: {
            totalRaised: 0,
            totalSpent: 0,
            donorCount: 0,
            committeeCount: 0,
            topDonors: [],
            primaryCommittees: [],
          },
        }),
      };

      // Build a fresh service with the funding mock injected via overrideProvider
      const moduleWithFundingOverride = await Test.createTestingModule({
        providers: [
          { provide: REGION_CACHE, useValue: mockCache },
          RegionCacheService,
          { provide: DbService, useValue: mockDb },
          RegionQueryService,
        ],
      })
        .overrideProvider(RegionQueryService)
        .useFactory({
          factory: (db: DbService, cache: RegionCacheService) =>
            new RegionQueryService(db, cache, mockFunding as never),
          inject: [DbService, RegionCacheService],
        })
        .compile();

      const svc =
        moduleWithFundingOverride.get<RegionQueryService>(RegionQueryService);
      const out = await svc.getPropositionFunding('prop-1');

      expect(mockFunding.getFunding).toHaveBeenCalledWith('prop-1');
      expect(out).not.toBeNull();
    });

    it('returns null when funding service is absent', async () => {
      // service created in beforeEach has no funding provider
      const result = await service.getPropositionFunding('prop-1');
      expect(result).toBeNull();
    });
  });

  describe('getMinutesById — summary receipt (#1450)', () => {
    const minutesRow = {
      id: 'm1',
      externalId: 'meet-1',
      body: 'Board of Supervisors',
      date: new Date('2026-10-01T00:00:00Z'),
      summary: 'The board adopted the budget.',
      summaryClaims: [],
      sourceUrl: 'https://example.gov/minutes.pdf',
      pageCount: 4,
      parsedAt: null,
      summaryPromptHash: '0f'.repeat(32),
      summaryPromptVersion: 'v1',
      summaryLlmModel: 'nemotron-3.5-lightning:30b-a3b',
      summaryLlmDigest: 'e7a64ff15fb1',
      summaryGeneratedAt: new Date('2026-11-17T12:00:00Z'),
    };

    it('selects the receipt columns, and never the archived bytes', async () => {
      mockDb.minutes.findUnique.mockResolvedValue(minutesRow as never);
      await service.getMinutesById('m1');
      const { select } = mockDb.minutes.findUnique.mock.calls[0][0] as {
        select: Record<string, unknown>;
      };
      expect(select).toMatchObject({
        summaryPromptHash: true,
        summaryLlmModel: true,
        summaryGeneratedAt: true,
      });
      expect(select).not.toHaveProperty('sourceVersion');
    });

    it('names the minutes document, with no fetch date it cannot show', async () => {
      mockDb.minutes.findUnique.mockResolvedValue(minutesRow as never);
      const result = await service.getMinutesById('m1');
      expect(result?.summaryProvenance).toMatchObject({
        kind: 'ai',
        promptHash: '0f'.repeat(32),
        promptVersion: 'v1',
        generatedAt: new Date('2026-11-17T12:00:00Z'),
        sourceUrl: 'https://example.gov/minutes.pdf',
      });
      expect(result?.summaryProvenance?.sourceFetchedAt).toBeUndefined();
    });

    it('has no receipt without a summary', async () => {
      mockDb.minutes.findUnique.mockResolvedValue({
        ...minutesRow,
        summary: null,
      } as never);
      const result = await service.getMinutesById('m1');
      expect(result?.summaryProvenance).toBeUndefined();
    });
  });

  describe('getBill — aiSummary coercion (#741)', () => {
    // Shared base row that getBill expects from Prisma. Tests vary only
    // the aiSummary field to exercise the boundary between the JSONB
    // column and the typed GraphQL BillAiSummary model.
    const baseBillRow = {
      id: 'bill-1',
      externalId: '20252026AB1',
      billNumber: 'AB 1',
      sessionYear: '2025-2026',
      measureTypeCode: 'AB',
      title: 'An act relating to housing.',
      subject: 'Housing',
      status: 'Enrolled',
      currentStageId: null,
      lastAction: null,
      lastActionDate: null,
      fiscalImpact: null,
      fullTextUrl: 'https://example.gov/bill.pdf',
      authorId: null,
      authorName: 'Wicks',
      sourceUrl: 'https://example.gov/bill',
      extractedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
      isDead: false,
      isActive: true,
      votes: [],
      coAuthors: [],
    };

    const validAiSummary = {
      plainEnglishSummary: 'Caps fees on small ADUs.',
      topics: ['housing'],
      whoItAffects: ['renters', 'homeowners'],
      fiscalImpact: { level: 'low', summary: 'Negligible state costs.' },
      stakeholderImpact: 'Landlords lose flexibility; renters gain rights.',
    };

    it('returns aiSummary as a typed object when the JSONB payload is well-formed', async () => {
      mockDb.bill.findUnique.mockResolvedValue({
        ...baseBillRow,
        aiSummary: validAiSummary,
      } as never);

      const result = await service.getBill('bill-1');

      expect(result?.aiSummary).toEqual(validAiSummary);
      expect(result?.aiSummary?.fiscalImpact.level).toBe('low');
      expect(result?.aiSummary?.topics).toEqual(['housing']);
    });

    it('names the export version an official bill was summarised from, and no page (#1450)', async () => {
      // billTextFor reads pubinfo_bill_versions.bill_xml; no page is fetched.
      mockDb.bill.findUnique.mockResolvedValue({
        ...baseBillRow,
        statusSource: 'official',
        aiSummarySourceVersion: '20250AB100199INT',
        aiSummary: validAiSummary,
        aiSummaryPromptHash: 'd1'.repeat(32),
      } as never);

      const result = await service.getBill('bill-1');

      expect(result?.aiSummaryProvenance).toMatchObject({
        kind: 'ai',
        sourceRef: '20250AB100199INT',
      });
      expect(result?.aiSummaryProvenance?.sourceUrl).toBeUndefined();
    });

    it('names nothing for an official bill with no recorded version', async () => {
      mockDb.bill.findUnique.mockResolvedValue({
        ...baseBillRow,
        statusSource: 'official',
        aiSummarySourceVersion: null,
        aiSummary: validAiSummary,
      } as never);

      const result = await service.getBill('bill-1');

      expect(result?.aiSummaryProvenance?.sourceUrl).toBeUndefined();
      expect(result?.aiSummaryProvenance?.sourceRef).toBeUndefined();
    });

    it('names the text page a page-sourced bill was summarised from (#1450)', async () => {
      mockDb.bill.findUnique.mockResolvedValue({
        ...baseBillRow,
        statusSource: 'page',
        aiSummary: validAiSummary,
        aiSummaryPromptHash: 'd1'.repeat(32),
        aiSummaryPromptVersion: 'v1',
        aiSummaryLlmModel: 'nemotron-3.5-lightning:30b-a3b',
        aiSummaryLlmDigest: 'e7a64ff15fb1',
        aiSummaryGeneratedAt: new Date('2026-11-03T00:00:00Z'),
      } as never);

      const result = await service.getBill('bill-1');

      expect(result?.aiSummaryProvenance).toMatchObject({
        kind: 'ai',
        promptHash: 'd1'.repeat(32),
        promptVersion: 'v1',
        sourceUrl: 'https://example.gov/bill.pdf',
      });
    });

    it('marks a summary that predates recording as AI with nothing recorded', async () => {
      mockDb.bill.findUnique.mockResolvedValue({
        ...baseBillRow,
        aiSummary: validAiSummary,
      } as never);

      const result = await service.getBill('bill-1');

      expect(result?.aiSummaryProvenance?.kind).toBe('ai');
      expect(result?.aiSummaryProvenance?.promptHash).toBeUndefined();
    });

    it('has no receipt for the { skip: true } sentinel', async () => {
      mockDb.bill.findUnique.mockResolvedValue({
        ...baseBillRow,
        aiSummary: { skip: true },
      } as never);

      const result = await service.getBill('bill-1');
      expect(result?.aiSummaryProvenance).toBeUndefined();
    });

    it('returns undefined aiSummary when the JSONB column is SQL NULL', async () => {
      mockDb.bill.findUnique.mockResolvedValue({
        ...baseBillRow,
        aiSummary: null,
      } as never);

      const result = await service.getBill('bill-1');
      expect(result?.aiSummary).toBeUndefined();
    });

    it('returns undefined aiSummary when the LLM emitted the { skip: true } sentinel', async () => {
      // Worker stores { skip: true } verbatim so the row exits the
      // re-enrich query (ai_summary IS NULL); the GraphQL layer must
      // present it as "no summary available", not as a corrupt one.
      mockDb.bill.findUnique.mockResolvedValue({
        ...baseBillRow,
        aiSummary: { skip: true },
      } as never);

      const result = await service.getBill('bill-1');
      expect(result?.aiSummary).toBeUndefined();
    });

    it('returns undefined aiSummary when a required field is missing', async () => {
      mockDb.bill.findUnique.mockResolvedValue({
        ...baseBillRow,
        aiSummary: { ...validAiSummary, fiscalImpact: undefined },
      } as never);

      const result = await service.getBill('bill-1');
      expect(result?.aiSummary).toBeUndefined();
    });

    it('returns undefined aiSummary when fiscalImpact is missing level/summary', async () => {
      mockDb.bill.findUnique.mockResolvedValue({
        ...baseBillRow,
        aiSummary: {
          ...validAiSummary,
          fiscalImpact: { level: 'low' }, // summary missing
        },
      } as never);

      const result = await service.getBill('bill-1');
      expect(result?.aiSummary).toBeUndefined();
    });

    it('filters non-string entries from topics/whoItAffects arrays', async () => {
      // Defensive: a future prompt template might allow numeric tag IDs
      // or accidentally emit nulls. Coercion drops them rather than
      // throwing — better degraded than 500.
      mockDb.bill.findUnique.mockResolvedValue({
        ...baseBillRow,
        aiSummary: {
          ...validAiSummary,
          topics: ['housing', 42, null, 'taxation'],
          whoItAffects: ['renters', { invalid: true }, 'parents'],
        },
      } as never);

      const result = await service.getBill('bill-1');
      expect(result?.aiSummary?.topics).toEqual(['housing', 'taxation']);
      expect(result?.aiSummary?.whoItAffects).toEqual(['renters', 'parents']);
    });

    it('exposes isDead and isActive on the mapped record', async () => {
      mockDb.bill.findUnique.mockResolvedValue({
        ...baseBillRow,
        isDead: true,
        isActive: false,
        aiSummary: null,
      } as never);
      const result = await service.getBill('bill-1');
      expect(result?.isDead).toBe(true);
      expect(result?.isActive).toBe(false);
    });
  });

  describe('getBills — lifecycle filter (#747)', () => {
    beforeEach(() => {
      mockDb.bill.findMany.mockResolvedValue([] as never);
      mockDb.bill.count.mockResolvedValue(0 as never);
    });

    it('defaults to ACTIVE — adds isActive:true to the where clause', async () => {
      await service.getBills(0, 10);
      expect(mockDb.bill.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ isActive: true }),
        }),
      );
      expect(mockDb.bill.count).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ isActive: true }),
        }),
      );
    });

    it('INACTIVE adds isActive:false (chaptered + dead together)', async () => {
      await service.getBills(
        0,
        10,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        BillLifecycle.INACTIVE,
      );
      expect(mockDb.bill.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ isActive: false }),
        }),
      );
    });

    it('ALL omits any lifecycle clause', async () => {
      await service.getBills(
        0,
        10,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        BillLifecycle.ALL,
      );
      const args = mockDb.bill.findMany.mock.calls[0][0] as {
        where: Record<string, unknown>;
      };
      expect(args.where).not.toHaveProperty('isActive');
      expect(args.where).not.toHaveProperty('isDead');
    });

    it('composes isActive:true with other filters', async () => {
      await service.getBills(0, 10, 'AB', '2025-2026', 'author-1');
      expect(mockDb.bill.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            isActive: true,
            measureTypeCode: 'AB',
            sessionYear: '2025-2026',
            authorId: 'author-1',
          }),
        }),
      );
    });
  });
});

describe('RegionQueryService — getMyCountySupervisors (#1136)', () => {
  let service: RegionQueryService;
  let mockDb: MockDbClient;

  const BOARD = [
    { id: 'r1', district: '1', name: 'Rebecca Hermosillo' },
    { id: 'r2', district: '2', name: 'David Rabbitt' },
    { id: 'r5', district: '5', name: 'Lynda Hopkins' },
  ];

  beforeEach(async () => {
    mockDb = createMockDbService();
    mockDb.representative.findMany.mockResolvedValue(BOARD as never);
    mockDb.regionPlugin.findUnique.mockResolvedValue({
      name: 'california-sonoma',
      enabled: true,
    } as never);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        { provide: REGION_CACHE, useValue: createMockCache() },
        RegionCacheService,
        { provide: DbService, useValue: mockDb },
        RegionQueryService,
      ],
    }).compile();
    service = module.get<RegionQueryService>(RegionQueryService);
  });

  /** First call resolves the COUNTY row, second the supervisorial district. */
  function resolveJurisdictions(supDistrictName: string | null) {
    mockDb.userJurisdiction.findFirst
      .mockResolvedValueOnce({
        jurisdiction: { fipsCode: '06097' },
      } as never)
      .mockResolvedValueOnce(
        (supDistrictName
          ? { jurisdiction: { name: supDistrictName } }
          : null) as never,
      );
  }

  it("returns only the user's own supervisor once their district resolves", async () => {
    resolveJurisdictions('Sonoma County Supervisorial District 5');
    const result = await service.getMyCountySupervisors('user-1');
    expect(result.map((r: { id: string }) => r.id)).toEqual(['r5']);
  });

  it('normalizes zero-padding between boundary and roster districts', async () => {
    // The jurisdiction name says "District 5"; a roster source could store
    // '05'. Digit extraction on both sides makes the comparison shape-proof.
    mockDb.representative.findMany.mockResolvedValue([
      { id: 'r5', district: '05', name: 'Lynda Hopkins' },
      { id: 'r1', district: '01', name: 'Rebecca Hermosillo' },
    ] as never);
    resolveJurisdictions('Sonoma County Supervisorial District 5');
    const result = await service.getMyCountySupervisors('user-1');
    expect(result.map((r: { id: string }) => r.id)).toEqual(['r5']);
  });

  it('returns the whole board when no supervisorial district has resolved', async () => {
    // 57 of 58 counties have no boundary data yet. "Your Board of
    // Supervisors" is honest; one arbitrary supervisor as "yours" is the
    // bug this feature closes.
    resolveJurisdictions(null);
    const result = await service.getMyCountySupervisors('user-1');
    expect(result).toHaveLength(3);
  });

  it('returns the whole board when the resolved district matches no roster row', async () => {
    // Boundary data and scraped roster disagreeing must not blank the
    // section: the board beats nobody.
    resolveJurisdictions('Sonoma County Supervisorial District 9');
    const result = await service.getMyCountySupervisors('user-1');
    expect(result).toHaveLength(3);
  });

  it('returns nothing when the county plugin is disabled', async () => {
    mockDb.regionPlugin.findUnique.mockResolvedValue({
      name: 'california-sonoma',
      enabled: false,
    } as never);
    resolveJurisdictions(null);
    const result = await service.getMyCountySupervisors('user-1');
    expect(result).toEqual([]);
  });

  describe('getCountySupervisorsAt — a visitor without an account (#1456)', () => {
    const COUNTY = { type: 'COUNTY', fipsCode: '06097', name: 'Sonoma County' };
    const SUP_5 = {
      type: 'COUNTY_SUPERVISOR_DISTRICT',
      fipsCode: null,
      name: 'Sonoma County Supervisorial District 5',
    };

    it("returns only the visitor's own supervisor when their district is among the ids", async () => {
      mockDb.jurisdiction.findMany.mockResolvedValue([COUNTY, SUP_5] as never);
      const result = await service.getCountySupervisorsAt(['c', 's']);
      expect(result.map((r: { id: string }) => r.id)).toEqual(['r5']);
      expect(mockDb.regionPlugin.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { fipsCode: '06097' } }),
      );
    });

    it('returns the whole board when no supervisorial district is among the ids', async () => {
      mockDb.jurisdiction.findMany.mockResolvedValue([COUNTY] as never);
      const result = await service.getCountySupervisorsAt(['c']);
      expect(result).toHaveLength(3);
    });

    it('returns nothing when no county is among the ids', async () => {
      mockDb.jurisdiction.findMany.mockResolvedValue([SUP_5] as never);
      const result = await service.getCountySupervisorsAt(['s']);
      expect(result).toEqual([]);
      expect(mockDb.regionPlugin.findUnique).not.toHaveBeenCalled();
    });

    it('returns nothing when the county plugin is disabled', async () => {
      mockDb.regionPlugin.findUnique.mockResolvedValue({
        name: 'california-sonoma',
        enabled: false,
      } as never);
      mockDb.jurisdiction.findMany.mockResolvedValue([COUNTY, SUP_5] as never);
      const result = await service.getCountySupervisorsAt(['c', 's']);
      expect(result).toEqual([]);
    });

    it('asks only for county and supervisorial rows, deduplicating ids', async () => {
      mockDb.jurisdiction.findMany.mockResolvedValue([] as never);
      await service.getCountySupervisorsAt(['c', 'c', 's']);
      expect(mockDb.jurisdiction.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: { in: ['c', 's'] },
            type: { in: ['COUNTY', 'COUNTY_SUPERVISOR_DISTRICT'] },
          }),
        }),
      );
    });

    it('does not query at all for an empty list', async () => {
      const result = await service.getCountySupervisorsAt([]);
      expect(result).toEqual([]);
      expect(mockDb.jurisdiction.findMany).not.toHaveBeenCalled();
    });
  });
});

describe('RegionQueryService — searchRegion paging window (#1154 review)', () => {
  /**
   * The deep-paging cap can't be reached with an integration fixture
   * (it needs >1000 matches), so the search service is stubbed to report
   * a large match set. Without the cap, `hasMore` stays true past the
   * window and Next lands on an empty page that renders as "no results"
   * for a query with thousands of hits.
   */
  function buildService(matched: number) {
    const searchService = {
      searchUnified: jest.fn().mockResolvedValue({
        rows: [],
        billCount: matched,
        propositionCount: 0,
        matched,
      }),
    };
    const db = {
      bill: { findMany: jest.fn().mockResolvedValue([]) },
      proposition: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const service = new RegionQueryService(
      db as never,
      { cachedQuery: (_k: string, fn: () => unknown) => fn() } as never,
      undefined,
      undefined,
      undefined,
      undefined,
      searchService as never,
    );
    return service;
  }

  it('keeps hasMore true while still inside the window', async () => {
    const service = buildService(5000);
    const page = await service.searchRegion('wildfire', undefined, 980, 10);
    expect(page.total).toBe(5000);
    expect(page.hasMore).toBe(true);
  });

  it('stops hasMore at the window even though thousands more matched', async () => {
    const service = buildService(5000);
    const page = await service.searchRegion('wildfire', undefined, 990, 10);
    // 990 + 10 === MAX_SEARCH_WINDOW: nothing further is reachable.
    expect(page.total).toBe(5000);
    expect(page.hasMore).toBe(false);
  });
});

describe('RegionQueryService — searchRegion additive fields (#1180)', () => {
  function buildService() {
    const searchService = {
      searchUnified: jest.fn().mockResolvedValue({
        rows: [],
        billCount: 7,
        propositionCount: 3,
        committeeCount: 2,
        matched: 12,
      }),
    };
    const db = {
      bill: { findMany: jest.fn().mockResolvedValue([]) },
      proposition: { findMany: jest.fn().mockResolvedValue([]) },
    };
    return new RegionQueryService(
      db as never,
      { cachedQuery: (_k: string, fn: () => unknown) => fn() } as never,
      undefined,
      undefined,
      undefined,
      undefined,
      searchService as never,
    );
  }

  // The state an empty result set otherwise hides: "we searched there and
  // found nothing" reads identically to "we never looked".
  it('reports every corpus as searched when no type filter is given', async () => {
    const page = await buildService().searchRegion(
      'wildfire',
      undefined,
      0,
      10,
    );
    expect([...page.searchedTypes].sort()).toEqual([
      'BILL',
      'COMMITTEE',
      'PROPOSITION',
    ]);
  });

  it('narrows searchedTypes to the filtered corpus', async () => {
    const page = await buildService().searchRegion(
      'wildfire',
      SearchResultType.PROPOSITION,
      0,
      10,
    );
    expect(page.searchedTypes).toEqual([SearchResultType.PROPOSITION]);
  });

  // Generic counts must agree with the two named fields they replace, or a
  // frontend migrating between them would show different numbers.
  it('reports generic counts matching billCount/propositionCount', async () => {
    const page = await buildService().searchRegion(
      'wildfire',
      undefined,
      0,
      10,
    );
    expect(page.counts).toEqual([
      { type: SearchResultType.BILL, count: page.billCount },
      { type: SearchResultType.PROPOSITION, count: page.propositionCount },
      { type: SearchResultType.COMMITTEE, count: 2 },
    ]);
  });

  it('keeps counts corpus-wide when a type filter narrows the results', async () => {
    // The facet chips advertise what you would get by switching, so these
    // stay corpus-wide even though searchedTypes narrows.
    const page = await buildService().searchRegion(
      'wildfire',
      SearchResultType.BILL,
      0,
      10,
    );
    expect(page.counts.map((c) => c.count)).toEqual([7, 3, 2]);
  });
});

describe('publicCommentLanguageOf (#1495)', () => {
  const meetings = (language?: string) => ({
    url: 'https://a.example/events',
    dataType: 'meetings',
    ...(language && {
      publicComment: { from: 'A:', to: 'B:', language },
    }),
  });

  it("is the language a region's meetings source names", () => {
    expect(
      publicCommentLanguageOf({ dataSources: [meetings('en'), meetings()] }),
    ).toBe('en');
  });

  it.each([
    ['no config', null],
    ['no publicComment', { dataSources: [meetings()] }],
    [
      'sources that disagree',
      { dataSources: [meetings('en'), meetings('es')] },
    ],
    [
      'a language on a source that is not meetings',
      { dataSources: [{ ...meetings('en'), dataType: 'bills' }] },
    ],
  ])('is null with %s', (_name, config) => {
    expect(publicCommentLanguageOf(config)).toBeNull();
  });
});

describe('meetingsSourceOf (#1490)', () => {
  const meetings = (url: unknown) => ({ url, dataType: 'meetings' });

  it("is the URL of a region's one meetings source", () => {
    expect(
      meetingsSourceOf({
        dataSources: [
          meetings('https://a.example/events'),
          { url: 'https://a.example/board', dataType: 'representatives' },
        ],
      }),
    ).toBe('https://a.example/events');
  });

  it('publishes neither a query string nor user info, which could carry a credential', () => {
    expect(
      meetingsSourceOf({
        dataSources: [
          meetings('https://user:pw@a.example/v1/events?token=s3cret#x'),
        ],
      }),
    ).toBe('https://a.example/v1/events');
  });

  it.each([
    ['no config', null],
    ['a URL that does not parse', { dataSources: [meetings('not a url')] }],
    ['no sources', {}],
    ['sources not a list', { dataSources: 'x' }],
    ['no meetings source', { dataSources: [{ url: 'u', dataType: 'bills' }] }],
    ['a meetings source without a URL', { dataSources: [meetings(7)] }],
    [
      'two meetings sources',
      { dataSources: [meetings('https://a'), meetings('https://b')] },
    ],
  ])('is null with %s', (_name, config) => {
    expect(meetingsSourceOf(config)).toBeNull();
  });
});

describe('county measures ordering (#1483)', () => {
  it('orders designations as a ballot does: A…Z, then AA; 9 before 10', () => {
    expect(['ab', 'b', 'aa', 'a'].sort(ballotOrder)).toEqual([
      'a',
      'b',
      'aa',
      'ab',
    ]);
    expect(['m-10', 'm-9', 'm-1'].sort(ballotOrder)).toEqual([
      'm-1',
      'm-9',
      'm-10',
    ]);
  });

  it('groups by election day, newest first, and skips an undated measure', () => {
    const m = (externalId: string, electionDate?: Date) =>
      ({ externalId, electionDate }) as never;
    const ballots = groupIntoBallots([
      m('j-b', new Date('2026-06-02T00:00:00Z')),
      m('n-b', new Date('2026-11-03T00:00:00Z')),
      // The same election, written at another time of day.
      m('n-a', new Date('2026-11-03T07:00:00Z')),
      m('undated'),
      m('j-a', new Date('2026-06-02T00:00:00Z')),
    ]);
    expect(
      ballots.map((b) => [
        b.electionDate.toISOString(),
        b.measures.map((x: { externalId: string }) => x.externalId),
      ]),
    ).toEqual([
      ['2026-11-03T00:00:00.000Z', ['n-a', 'n-b']],
      ['2026-06-02T00:00:00.000Z', ['j-a', 'j-b']],
    ]);
  });

  it('takes the most recent distinct election days', () => {
    expect(
      recentElectionDays(
        [
          new Date('2024-03-05T00:00:00Z'),
          new Date('2026-11-03T07:00:00Z'),
          new Date('2026-06-02T00:00:00Z'),
          new Date('2026-11-03T00:00:00Z'),
        ],
        2,
      ),
    ).toEqual(['2026-11-03', '2026-06-02']);
    expect(recentElectionDays([], 2)).toEqual([]);
  });
});

describe('calendarDay (#1497)', () => {
  it("names the day an instant falls on in a zone's own time", () => {
    const instant = new Date('2026-11-04T05:00:00Z');
    expect(calendarDay(instant, 'UTC')).toBe('2026-11-04');
    expect(calendarDay(instant, 'America/Los_Angeles')).toBe('2026-11-03');
    expect(calendarDay(instant, 'Etc/GMT+12')).toBe('2026-11-03');
  });
});
