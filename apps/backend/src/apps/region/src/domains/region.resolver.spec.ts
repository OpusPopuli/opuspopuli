/* eslint-disable @typescript-eslint/no-explicit-any */
import { Test, TestingModule } from '@nestjs/testing';
import { createMock } from '@golevelup/ts-jest';

import { AUDIT_METADATA_KEY } from 'src/common/decorators/audit.decorator';
import { IS_PUBLIC_KEY } from 'src/common/decorators/public.decorator';
import { publicCommentOf, RegionResolver } from './region.resolver';
import { RegionSearchService } from './region-search.service';
import { RegionDomainService } from './region.service';
import { PipelineJobService } from './pipeline-job.service';
import { QueueService } from '@opuspopuli/queue-provider';
import { CountyThresholdQueryService } from './county-threshold-query.service';
import { CountyGovernmentsQueryService } from './county-governments-query.service';
import { CountyStatisticsQueryService } from './county-statistics-query.service';
import { StateLegislatureQueryService } from './state-legislature-query.service';
import { DataSourcesQueryService } from './data-sources-query.service';
import { DataTypeGQL } from './models/region-info.model';
import { SyncJobStatus, SyncTriggerSource } from './models/pipeline-job.model';

describe('RegionResolver', () => {
  let resolver: RegionResolver;
  let regionService: jest.Mocked<RegionDomainService>;
  let pipelineJobService: jest.Mocked<PipelineJobService>;
  let queueService: jest.Mocked<QueueService>;
  let countyThresholdQuery: jest.Mocked<CountyThresholdQueryService>;
  let countyGovernmentsQuery: { forCounty: jest.Mock };
  let countyStatisticsQuery: { forCounty: jest.Mock; layer: jest.Mock };
  let stateLegislatureQuery: { forCounty: jest.Mock };
  let dataSourcesQuery: {
    forCounty: jest.Mock;
    index: jest.Mock;
    invalidate: jest.Mock;
  };
  let searchSuggest: jest.Mock;

  const mockRegionInfo = {
    id: 'test-region',
    name: 'Test Region',
    description: 'A test region',
    timezone: 'America/Los_Angeles',
    dataSourceUrls: ['https://example.com'],
    supportedDataTypes: [
      DataTypeGQL.PROPOSITIONS,
      DataTypeGQL.MEETINGS,
      DataTypeGQL.REPRESENTATIVES,
    ],
  };

  const mockProposition: any = {
    id: '1',
    externalId: 'prop-1',
    title: 'Test Proposition',
    summary: 'Summary',
    fullText: null,
    status: 'pending',
    electionDate: null,
    sourceUrl: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
  };

  const mockMeeting: any = {
    id: '1',
    externalId: 'meeting-1',
    title: 'Test Meeting',
    body: 'Council',
    scheduledAt: new Date(),
    location: null,
    agendaUrl: null,
    videoUrl: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
  };

  const mockRepresentative: any = {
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
  };

  const mockCommittee: any = {
    id: '1',
    externalId: 'comm-1',
    name: 'Test Committee',
    type: 'pac',
    candidateName: null,
    candidateOffice: null,
    propositionId: null,
    party: null,
    status: 'active',
    sourceSystem: 'cal-access',
    sourceUrl: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const mockContribution: any = {
    id: '1',
    externalId: 'contrib-1',
    committeeId: 'comm-1',
    donorName: 'Jane Smith',
    donorType: 'individual',
    donorEmployer: null,
    donorOccupation: null,
    donorCity: null,
    donorState: null,
    donorZip: null,
    amount: 500,
    date: new Date(),
    electionType: null,
    contributionType: null,
    sourceSystem: 'cal-access',
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const mockExpenditure: any = {
    id: '1',
    externalId: 'exp-1',
    committeeId: 'comm-1',
    payeeName: 'Ad Agency Inc',
    amount: 1500,
    date: new Date(),
    purposeDescription: null,
    expenditureCode: null,
    candidateName: null,
    propositionTitle: null,
    supportOrOppose: null,
    sourceSystem: 'cal-access',
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const mockIndependentExpenditure: any = {
    id: '1',
    externalId: 'ie-1',
    committeeId: 'comm-1',
    committeeName: 'Test IE Committee',
    candidateName: null,
    propositionTitle: null,
    supportOrOppose: 'support',
    amount: 25000,
    date: new Date(),
    electionDate: null,
    description: null,
    sourceSystem: 'cal-access',
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const mockJob = {
    jobId: 'job-uuid-1',
    status: SyncJobStatus.QUEUED,
    triggerSource: SyncTriggerSource.MANUAL,
    regionId: undefined,
    dataTypes: [],
    enqueuedAt: new Date(),
    startedAt: undefined,
    finishedAt: undefined,
    errorMessage: undefined,
    results: undefined,
    elapsedMs: undefined,
  };

  beforeEach(async () => {
    const mockRegionService = createMock<RegionDomainService>();
    const mockPipelineJobService = createMock<PipelineJobService>();
    const mockQueueService = createMock<QueueService>();

    mockPipelineJobService.create.mockResolvedValue({ id: 'job-uuid-1' });
    mockPipelineJobService.markSucceeded.mockResolvedValue(undefined);
    mockPipelineJobService.markFailed.mockResolvedValue(undefined);
    mockPipelineJobService.findById.mockResolvedValue(mockJob as any);
    mockQueueService.enqueue.mockResolvedValue('job-uuid-1');

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RegionResolver,
        { provide: RegionDomainService, useValue: mockRegionService },
        { provide: PipelineJobService, useValue: mockPipelineJobService },
        { provide: QueueService, useValue: mockQueueService },
        // Minimal stub — the derived fields are exercised in
        // county-threshold-query.service.spec.ts, and the resolver only
        // forwards to findAll().
        {
          provide: CountyThresholdQueryService,
          useValue: { findAll: jest.fn().mockResolvedValue([]) },
        },
        // Ranking/suggest SQL is exercised against a real DB in
        // __tests__/integration/region/region-search.integration.spec.ts;
        // the resolver only clamps + forwards.
        {
          provide: RegionSearchService,
          useValue: { suggest: jest.fn().mockResolvedValue([]) },
        },
        // Its SQL runs against a real DB in
        // __tests__/integration/region/county-governments.integration.spec.ts.
        {
          provide: CountyGovernmentsQueryService,
          useValue: { forCounty: jest.fn() },
        },
        // Its SQL runs against a real DB in
        // __tests__/integration/region/county-statistics.integration.spec.ts.
        {
          provide: CountyStatisticsQueryService,
          useValue: { forCounty: jest.fn(), layer: jest.fn() },
        },
        // Its SQL runs against a real DB in
        // __tests__/integration/region/state-legislature.integration.spec.ts.
        {
          provide: StateLegislatureQueryService,
          useValue: { forCounty: jest.fn() },
        },
        // Its SQL runs against a real DB in
        // __tests__/integration/region/data-sources.integration.spec.ts.
        {
          provide: DataSourcesQueryService,
          useValue: {
            forCounty: jest.fn(),
            index: jest.fn(),
            invalidate: jest.fn().mockResolvedValue(undefined),
          },
        },
      ],
    }).compile();

    resolver = module.get<RegionResolver>(RegionResolver);
    countyThresholdQuery = module.get(CountyThresholdQueryService);
    countyGovernmentsQuery = module.get(CountyGovernmentsQueryService);
    countyStatisticsQuery = module.get(CountyStatisticsQueryService);
    stateLegislatureQuery = module.get(StateLegislatureQueryService);
    dataSourcesQuery = module.get(DataSourcesQueryService);
    searchSuggest = (
      module.get(RegionSearchService) as unknown as { suggest: jest.Mock }
    ).suggest;
    regionService = module.get(RegionDomainService);
    pipelineJobService = module.get(PipelineJobService);
    queueService = module.get(QueueService);
  });

  it('should be defined', () => {
    expect(resolver).toBeDefined();
  });

  describe('countyThresholds', () => {
    it('forwards to the query service', async () => {
      const rows = [{ fips: '06057', name: 'Nevada County' }];
      countyThresholdQuery.findAll.mockResolvedValue(rows as never);

      await expect(resolver.countyThresholds()).resolves.toBe(rows);
    });

    it('is @Public — the landing page has no session', async () => {
      // The page's whole argument is that a citizen can see what their county
      // requires without an account. Guarding this query defeats the surface
      // it exists for, so the decorator is pinned rather than assumed.
      const isPublic = Reflect.getMetadata(
        'isPublic',
        RegionResolver.prototype.countyThresholds,
      );
      expect(isPublic).toBe(true);
    });
  });

  describe('countySupervisorsAt (#1456)', () => {
    it("forwards the visitor's jurisdiction ids", async () => {
      regionService.getCountySupervisorsAt.mockResolvedValue([] as never);
      await resolver.countySupervisorsAt({ ids: ['c', 's'] });
      expect(regionService.getCountySupervisorsAt).toHaveBeenCalledWith([
        'c',
        's',
      ]);
    });

    it.each(['countySupervisorsAt', 'representativesByDistricts'] as const)(
      '%s is open to visitors and kept out of the audit log',
      (name) => {
        // An audit row would pair the visitor's districts with their IP: the
        // location record the public lookup promises not to keep. Found for
        // representativesByDistricts by /op-verify, on UAT.
        const handler = RegionResolver.prototype[name];
        expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBe(true);
        expect(Reflect.getMetadata(AUDIT_METADATA_KEY, handler)).toEqual({
          skipAudit: true,
        });
      },
    );
  });

  describe('countyBoard (#1481)', () => {
    it("returns the county's board with members mapped for GraphQL", async () => {
      regionService.getCountyBoard.mockResolvedValue({
        fips: '06097',
        loaded: true,
        seatCount: 1,
        members: [
          {
            id: 'r1',
            externalId: 'x1',
            name: 'Ada Member',
            chamber: 'Board of Supervisors',
            district: '1',
            party: 'Nonpartisan',
          },
        ],
        districtLinesLoaded: true,
      } as never);

      const board = await resolver.countyBoard({ fips: '06097' });

      expect(regionService.getCountyBoard).toHaveBeenCalledWith('06097');
      expect(board.seatCount).toBe(1);
      expect(board.members[0]).toEqual(
        expect.objectContaining({
          id: 'r1',
          name: 'Ada Member',
          district: '1',
        }),
      );
    });

    it('is public and audited like any read: a county chosen from a list is not personal', () => {
      const handler = RegionResolver.prototype.countyBoard;
      expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBe(true);
      expect(Reflect.getMetadata(AUDIT_METADATA_KEY, handler)).toBeUndefined();
    });
  });

  describe('meetings by county (#1482)', () => {
    it("returns a county's upcoming meetings with nulls as undefined", async () => {
      regionService.getUpcomingMeetings.mockResolvedValue([
        {
          id: 'm1',
          externalId: 'x',
          title: 'Board',
          body: 'Board of Supervisors',
          scheduledAt: new Date('2026-12-02T17:00:00Z'),
          location: null,
          agendaUrl: 'https://county.example/agenda',
          videoUrl: null,
        },
      ] as never);

      const meetings = await resolver.upcomingMeetings({
        fips: '06097',
        take: 3,
      });

      expect(regionService.getUpcomingMeetings).toHaveBeenCalledWith(
        '06097',
        3,
      );
      expect(meetings[0].location).toBeUndefined();
      expect(meetings[0].agendaUrl).toBe('https://county.example/agenda');
    });

    it("returns a county's meetings count with its source (#1490)", async () => {
      const since = new Date('2025-12-06');
      const answer = {
        fips: '06097',
        since,
        count: 48,
        sourceUrl: 'https://county.example/events',
        retrievedAt: new Date('2026-12-05'),
      };
      regionService.getMeetingsCount.mockResolvedValue(answer);
      await expect(
        resolver.meetingsCount({ fips: '06097', since }),
      ).resolves.toBe(answer);
    });

    it('passes a null count through: not in the record is not zero', async () => {
      regionService.getMeetingsCount.mockResolvedValue(null);
      const since = new Date('2026-01-01');
      await expect(
        resolver.meetingsCount({ fips: '06003', since }),
      ).resolves.toBeNull();
      expect(regionService.getMeetingsCount).toHaveBeenCalledWith(
        '06003',
        since,
      );
    });

    it("returns a county's measures as the service reads them (#1483)", async () => {
      const answer = {
        fips: '06097',
        loaded: true,
        elections: [
          { electionDate: new Date('2026-11-03T00:00:00Z'), measures: [] },
        ],
      };
      regionService.getCountyMeasures.mockResolvedValue(answer);
      await expect(
        resolver.countyMeasures({ fips: '06097', elections: 2 }),
      ).resolves.toEqual(answer);
      expect(regionService.getCountyMeasures).toHaveBeenCalledWith('06097', 2);
    });

    it("returns a county's governments as the query reads them (#1484)", async () => {
      const answer = {
        fips: '06097',
        loaded: true,
        cities: [],
        schoolDistricts: [],
      };
      countyGovernmentsQuery.forCounty.mockResolvedValue(answer);
      await expect(
        resolver.countyGovernments({ fips: '06097' }),
      ).resolves.toEqual(answer);
      expect(countyGovernmentsQuery.forCounty).toHaveBeenCalledWith('06097');
    });

    it("returns a county's figures as the query reads them (#1485)", async () => {
      countyStatisticsQuery.forCounty.mockResolvedValue([]);
      await expect(
        resolver.countyStatistics({ fips: '06097' }),
      ).resolves.toEqual([]);
      expect(countyStatisticsQuery.forCounty).toHaveBeenCalledWith('06097');
    });

    it('returns one figure for every county as the query reads it (#1576)', async () => {
      countyStatisticsQuery.layer.mockResolvedValue(null);
      await expect(
        resolver.countyStatisticLayer({ metric: 'turnout_registered' }),
      ).resolves.toBeNull();
      expect(countyStatisticsQuery.layer).toHaveBeenCalledWith(
        'turnout_registered',
      );
    });

    it("returns a county's state legislature as the query reads it (#1553)", async () => {
      const answer = { fips: '06097', chambers: [] };
      stateLegislatureQuery.forCounty.mockResolvedValue(answer);
      await expect(
        resolver.stateLegislature({ fips: '06097' }),
      ).resolves.toEqual(answer);
      expect(stateLegislatureQuery.forCounty).toHaveBeenCalledWith('06097');
    });

    it("returns a county's data sources as the query reads them (#1600)", async () => {
      const answer = { regionId: 'california-napa', sources: [] };
      dataSourcesQuery.forCounty.mockResolvedValue(answer);
      await expect(
        resolver.countyDataSources({ fips: '06055' }),
      ).resolves.toEqual(answer);
      expect(dataSourcesQuery.forCounty).toHaveBeenCalledWith('06055');
    });

    it('returns the data sources index as the query reads it (#1600)', async () => {
      dataSourcesQuery.index.mockResolvedValue([]);
      await expect(resolver.dataSourcesIndex()).resolves.toEqual([]);
    });

    it('passes a null next election through: none in the calendar (#1497)', async () => {
      regionService.getNextElection.mockResolvedValue(null);
      await expect(
        resolver.nextElection({ fips: '06097' }),
      ).resolves.toBeNull();
      expect(regionService.getNextElection).toHaveBeenCalledWith('06097');
    });

    it.each([
      'upcomingMeetings',
      'meetingsCount',
      'countyMeasures',
      'countyGovernments',
      'nextElection',
      'countyStatistics',
      'stateLegislature',
      'countyDataSources',
      'dataSourcesIndex',
    ] as const)('%s is public', (name) => {
      expect(
        Reflect.getMetadata(IS_PUBLIC_KEY, RegionResolver.prototype[name]),
      ).toBe(true);
    });
  });

  describe('regionInfo', () => {
    it('should return region info with civics merged in', async () => {
      regionService.getRegionInfo.mockReturnValue(mockRegionInfo);
      (regionService.getCivicsData as jest.Mock).mockResolvedValue(null);
      const government = { chambers: [], countyBoard: null };
      (regionService.getGovernmentNames as jest.Mock).mockResolvedValue(
        government,
      );

      const result = await resolver.regionInfo();

      expect(result).toEqual({
        ...mockRegionInfo,
        civics: undefined,
        government,
      });
      expect(regionService.getGovernmentNames).toHaveBeenCalledWith(
        mockRegionInfo.id,
      );
      expect(regionService.getRegionInfo).toHaveBeenCalled();
      expect(regionService.getCivicsData).toHaveBeenCalledWith(
        mockRegionInfo.id,
      );
    });
  });

  describe('propositions', () => {
    it('should return paginated propositions', async () => {
      const mockPaginatedResult = {
        items: [mockProposition],
        total: 1,
        hasMore: false,
      };
      regionService.getPropositions.mockResolvedValue(mockPaginatedResult);

      const result = await resolver.propositions({ skip: 0, take: 10 });

      expect(result).toEqual(mockPaginatedResult);
      expect(regionService.getPropositions).toHaveBeenCalledWith(
        0,
        10,
        undefined,
        undefined,
        undefined,
        undefined,
      );
    });

    it('should use default pagination values', async () => {
      const mockPaginatedResult = {
        items: [],
        total: 0,
        hasMore: false,
      };
      regionService.getPropositions.mockResolvedValue(mockPaginatedResult);

      await resolver.propositions({ skip: 0, take: 10 });

      expect(regionService.getPropositions).toHaveBeenCalledWith(
        0,
        10,
        undefined,
        undefined,
        undefined,
        undefined,
      );
    });
  });

  describe('proposition', () => {
    it('should return a single proposition', async () => {
      regionService.getProposition.mockResolvedValue(mockProposition);

      const result = await resolver.proposition('1');

      expect(result).toBeDefined();
      expect(result?.id).toBe('1');
      expect(regionService.getProposition).toHaveBeenCalledWith('1');
    });

    it('should return null if proposition not found', async () => {
      regionService.getProposition.mockResolvedValue(null);

      const result = await resolver.proposition('nonexistent');

      expect(result).toBeNull();
    });
  });

  describe('propositionFunding', () => {
    const mockFunding = {
      propositionId: 'prop-1',
      asOf: new Date('2026-04-25T00:00:00Z'),
      support: {
        totalRaised: 100_000,
        totalSpent: 80_000,
        donorCount: 5,
        committeeCount: 1,
        topDonors: [
          { donorName: 'A. Donor', totalAmount: 50_000, contributionCount: 2 },
        ],
        primaryCommittees: [
          { id: 'c-1', name: 'Yes on Prop 1', totalRaised: 100_000 },
        ],
      },
      oppose: {
        totalRaised: 0,
        totalSpent: 0,
        donorCount: 0,
        committeeCount: 0,
        topDonors: [],
        primaryCommittees: [],
      },
    };

    it('returns the aggregated funding shape from the service', async () => {
      regionService.getPropositionFunding.mockResolvedValue(mockFunding as any);

      const result = await resolver.propositionFunding('prop-1');

      expect(result).not.toBeNull();
      expect(result?.support.totalRaised).toBe(100_000);
      expect(result?.support.topDonors[0].donorName).toBe('A. Donor');
      expect(regionService.getPropositionFunding).toHaveBeenCalledWith(
        'prop-1',
      );
    });

    it('returns null when the service has no funding data wired', async () => {
      regionService.getPropositionFunding.mockResolvedValue(null);

      const result = await resolver.propositionFunding('prop-1');

      expect(result).toBeNull();
    });
  });

  describe('regeneratePropositionAnalysis', () => {
    it('should re-fetch and return the proposition after a successful regenerate', async () => {
      regionService.regeneratePropositionAnalysis.mockResolvedValue(true);
      regionService.getProposition.mockResolvedValue(mockProposition);

      const result = await resolver.regeneratePropositionAnalysis('1');

      expect(regionService.regeneratePropositionAnalysis).toHaveBeenCalledWith(
        '1',
      );
      expect(regionService.getProposition).toHaveBeenCalledWith('1');
      expect(result?.id).toBe('1');
    });

    it('should return null when the proposition vanishes between regenerate and fetch', async () => {
      regionService.regeneratePropositionAnalysis.mockResolvedValue(false);
      regionService.getProposition.mockResolvedValue(null);

      const result = await resolver.regeneratePropositionAnalysis('missing');

      expect(result).toBeNull();
    });
  });

  describe('meetings', () => {
    it('should return paginated meetings', async () => {
      const mockPaginatedResult = {
        items: [mockMeeting],
        total: 1,
        hasMore: false,
      };
      regionService.getMeetings.mockResolvedValue(mockPaginatedResult);

      const result = await resolver.meetings({ skip: 0, take: 10 });

      // Each row as the API serves it (#1495): absent, not null, fields, and
      // no public comment where no agenda has been read.
      expect(result).toEqual({
        ...mockPaginatedResult,
        items: [
          {
            ...mockMeeting,
            location: undefined,
            agendaUrl: undefined,
            videoUrl: undefined,
            publicComment: null,
          },
        ],
      });
      expect(regionService.getMeetings).toHaveBeenCalledWith(0, 10, undefined);
    });

    it("serves a listed meeting's public comment as an object, not its column (#1495)", async () => {
      const upcoming = {
        ...mockMeeting,
        scheduledAt: new Date(Date.now() + 86_400_000),
        agendaUrl: 'https://meetings.example.gov/agenda/1.pdf',
        publicComment: 'PUBLIC COMMENT: Speak in person.',
        publicCommentRetrievedAt: new Date('2026-12-06T10:00:00Z'),
      };
      regionService.getMeetings.mockResolvedValue({
        items: [upcoming],
        total: 1,
        hasMore: false,
      } as never);

      const result = await resolver.meetings({ skip: 0, take: 10 });

      expect(result.items[0].publicComment).toEqual({
        text: 'PUBLIC COMMENT: Speak in person.',
        sourceUrl: 'https://meetings.example.gov/agenda/1.pdf',
        retrievedAt: new Date('2026-12-06T10:00:00Z'),
        language: null,
      });
    });
  });

  describe('meeting', () => {
    it('should return a single meeting', async () => {
      regionService.getMeeting.mockResolvedValue(mockMeeting);

      const result = await resolver.meeting('1');

      // Resolver converts null to undefined for optional fields; no
      // agenda has been read, so there's no public comment (#1495).
      expect(result).toEqual({
        ...mockMeeting,
        location: undefined,
        agendaUrl: undefined,
        videoUrl: undefined,
        publicComment: null,
      });
      expect(regionService.getMeeting).toHaveBeenCalledWith('1');
    });

    it('should return null if meeting not found', async () => {
      regionService.getMeeting.mockResolvedValue(null);

      const result = await resolver.meeting('nonexistent');

      expect(result).toBeNull();
    });
  });

  describe('representatives', () => {
    it('should return paginated representatives', async () => {
      const mockPaginatedResult = {
        items: [mockRepresentative],
        total: 1,
        hasMore: false,
      };
      regionService.getRepresentatives.mockResolvedValue(mockPaginatedResult);

      const result = await resolver.representatives({ skip: 0, take: 10 });

      expect(result).toEqual(mockPaginatedResult);
      expect(regionService.getRepresentatives).toHaveBeenCalledWith(
        0,
        10,
        undefined,
      );
    });

    it('should filter by chamber when provided', async () => {
      const mockPaginatedResult = {
        items: [mockRepresentative],
        total: 1,
        hasMore: false,
      };
      regionService.getRepresentatives.mockResolvedValue(mockPaginatedResult);

      await resolver.representatives({ skip: 0, take: 10 }, 'Senate');

      expect(regionService.getRepresentatives).toHaveBeenCalledWith(
        0,
        10,
        'Senate',
      );
    });
  });

  describe('representative', () => {
    it('should return a single representative', async () => {
      regionService.getRepresentative.mockResolvedValue(mockRepresentative);

      const result = await resolver.representative('1');

      // Resolver converts null to undefined for optional fields
      expect(result).toEqual({
        ...mockRepresentative,
        photoUrl: undefined,
        contactInfo: undefined,
      });
      expect(regionService.getRepresentative).toHaveBeenCalledWith('1');
    });

    it('carries a receipt for each generated text on the page (#1450)', async () => {
      const fetchedAt = new Date('2026-10-30T00:00:00Z');
      regionService.getRepresentative.mockResolvedValue({
        ...mockRepresentative,
        bio: 'Official biography.',
        bioSource: 'scraped',
        // Left over from an earlier AI run: must not reach the receipt.
        bioLlmModel: 'stale-model',
        bioGeneratedAt: new Date('2026-01-01T00:00:00Z'),
        sourceVersion: { sourceUrl: 'https://example.gov/member', fetchedAt },
        committeesSummary: 'Serves on Health.',
        committeesSummaryPromptHash: null,
        committeesSummarySourceHash: 'ab'.repeat(32),
        committeesSummaryGeneratedAt: new Date('2026-11-02T00:00:00Z'),
        activitySummary: 'Voted on 12 bills.',
        activitySummaryPromptHash: '36'.repeat(32),
        activitySummaryLlmModel: 'nemotron-3.5-lightning:30b-a3b',
      });

      const result = await resolver.representative('1');

      // The page, word for word — but no fetch date: the sync re-points
      // sourceVersion at every fetch.
      expect(result?.bioProvenance).toEqual({
        kind: 'scraped',
        sourceUrl: 'https://example.gov/member',
      });
      expect(result?.committeesSummaryProvenance).toMatchObject({
        kind: 'deterministic',
        generatedAt: new Date('2026-11-02T00:00:00Z'),
      });
      expect(result?.activitySummaryProvenance).toMatchObject({
        kind: 'ai',
        promptHash: '36'.repeat(32),
        llmModel: 'nemotron-3.5-lightning:30b-a3b',
        sourceUrl: undefined,
      });
    });

    it('names no source for a generated bio: the model read our record, not the page', async () => {
      regionService.getRepresentative.mockResolvedValue({
        ...mockRepresentative,
        bio: 'Generated biography.',
        bioSource: 'ai-generated',
        bioPromptHash: 'c4'.repeat(32),
        sourceVersion: {
          sourceUrl: 'https://example.gov/member',
          fetchedAt: new Date('2026-10-30T00:00:00Z'),
        },
      });

      const result = await resolver.representative('1');

      expect(result?.bioProvenance).toMatchObject({
        kind: 'ai',
        promptHash: 'c4'.repeat(32),
      });
      expect(result?.bioProvenance?.sourceUrl).toBeUndefined();
    });

    it('cites the page the member was read from (#1561)', async () => {
      regionService.getRepresentative.mockResolvedValue({
        ...mockRepresentative,
        sourceVersion: {
          sourceUrl: 'https://example.gov/member',
          fetchedAt: new Date('2026-10-30T00:00:00Z'),
        },
      });

      const result = await resolver.representative('1');

      expect(result?.sourceUrl).toBe('https://example.gov/member');
    });

    it('cites no page for a member with no archived page', async () => {
      regionService.getRepresentative.mockResolvedValue({
        ...mockRepresentative,
        sourceVersion: null,
      });

      const result = await resolver.representative('1');

      expect(result?.sourceUrl).toBeUndefined();
    });

    it('should return null if representative not found', async () => {
      regionService.getRepresentative.mockResolvedValue(null);

      const result = await resolver.representative('nonexistent');

      expect(result).toBeNull();
    });
  });

  describe('representativesByDistricts', () => {
    it('should call service with district strings', async () => {
      regionService.getRepresentativesByDistricts.mockResolvedValue([
        mockRepresentative,
      ]);

      const result = await resolver.representativesByDistricts(
        'Congressional District 2',
        'State Senate District 5',
        'Assembly District 12',
      );

      expect(regionService.getRepresentativesByDistricts).toHaveBeenCalledWith(
        'Congressional District 2',
        'State Senate District 5',
        'Assembly District 12',
      );
      expect(result).toHaveLength(1);
    });

    it('should convert null party/photoUrl/bio to undefined', async () => {
      const repWithNulls = {
        ...mockRepresentative,
        party: null,
        photoUrl: null,
        bio: null,
        contactInfo: null,
      };
      regionService.getRepresentativesByDistricts.mockResolvedValue([
        repWithNulls,
      ]);

      const result = await resolver.representativesByDistricts(
        undefined,
        'State Senate District 5',
        undefined,
      );

      expect(result[0].party).toBeUndefined();
      expect(result[0].photoUrl).toBeUndefined();
      expect(result[0].bio).toBeUndefined();
      expect(result[0].contactInfo).toBeUndefined();
    });

    it('should return empty array when service returns empty', async () => {
      regionService.getRepresentativesByDistricts.mockResolvedValue([]);

      const result = await resolver.representativesByDistricts();

      expect(result).toEqual([]);
    });
  });

  // ==========================================
  // CAMPAIGN FINANCE QUERIES
  // ==========================================

  describe('committees', () => {
    it('should return paginated committees', async () => {
      const mockPaginatedResult = {
        items: [mockCommittee],
        total: 1,
        hasMore: false,
      };
      regionService.getCommittees.mockResolvedValue(mockPaginatedResult);

      const result = await resolver.committees({ skip: 0, take: 10 });

      expect(result).toEqual(mockPaginatedResult);
      expect(regionService.getCommittees).toHaveBeenCalledWith(
        0,
        10,
        undefined,
      );
    });

    it('should filter by sourceSystem when provided', async () => {
      const mockPaginatedResult = {
        items: [mockCommittee],
        total: 1,
        hasMore: false,
      };
      regionService.getCommittees.mockResolvedValue(mockPaginatedResult);

      await resolver.committees({ skip: 0, take: 10 }, 'cal-access');

      expect(regionService.getCommittees).toHaveBeenCalledWith(
        0,
        10,
        'cal-access',
      );
    });
  });

  describe('committee', () => {
    it('should return a single committee', async () => {
      regionService.getCommittee.mockResolvedValue(mockCommittee);

      const result = await resolver.committee('1');

      expect(result).toEqual({
        ...mockCommittee,
        candidateName: undefined,
        candidateOffice: undefined,
        propositionId: undefined,
        party: undefined,
        sourceUrl: undefined,
      });
      expect(regionService.getCommittee).toHaveBeenCalledWith('1');
    });

    it('should return null if committee not found', async () => {
      regionService.getCommittee.mockResolvedValue(null);

      const result = await resolver.committee('nonexistent');

      expect(result).toBeNull();
    });
  });

  describe('contributions', () => {
    it('should return paginated contributions', async () => {
      const mockPaginatedResult = {
        items: [mockContribution],
        total: 1,
        hasMore: false,
      };
      regionService.getContributions.mockResolvedValue(mockPaginatedResult);

      const result = await resolver.contributions({ skip: 0, take: 10 });

      expect(result).toEqual(mockPaginatedResult);
      expect(regionService.getContributions).toHaveBeenCalledWith(
        0,
        10,
        undefined,
        undefined,
      );
    });

    it('should filter by committeeId and sourceSystem', async () => {
      const mockPaginatedResult = {
        items: [mockContribution],
        total: 1,
        hasMore: false,
      };
      regionService.getContributions.mockResolvedValue(mockPaginatedResult);

      await resolver.contributions(
        { skip: 0, take: 10 },
        'comm-1',
        'cal-access',
      );

      expect(regionService.getContributions).toHaveBeenCalledWith(
        0,
        10,
        'comm-1',
        'cal-access',
      );
    });
  });

  describe('contribution', () => {
    it('should return a single contribution with amount as number', async () => {
      regionService.getContribution.mockResolvedValue(mockContribution);

      const result = await resolver.contribution('1');

      expect(result).toEqual({
        ...mockContribution,
        amount: 500,
        donorEmployer: undefined,
        donorOccupation: undefined,
        donorCity: undefined,
        donorState: undefined,
        donorZip: undefined,
        electionType: undefined,
        contributionType: undefined,
      });
      expect(regionService.getContribution).toHaveBeenCalledWith('1');
    });

    it('should return null if contribution not found', async () => {
      regionService.getContribution.mockResolvedValue(null);

      const result = await resolver.contribution('nonexistent');

      expect(result).toBeNull();
    });
  });

  describe('expenditures', () => {
    it('should return paginated expenditures', async () => {
      const mockPaginatedResult = {
        items: [mockExpenditure],
        total: 1,
        hasMore: false,
      };
      regionService.getExpenditures.mockResolvedValue(mockPaginatedResult);

      const result = await resolver.expenditures({ skip: 0, take: 10 });

      expect(result).toEqual(mockPaginatedResult);
      expect(regionService.getExpenditures).toHaveBeenCalledWith(
        0,
        10,
        undefined,
        undefined,
      );
    });

    it('should filter by committeeId and sourceSystem', async () => {
      const mockPaginatedResult = {
        items: [mockExpenditure],
        total: 1,
        hasMore: false,
      };
      regionService.getExpenditures.mockResolvedValue(mockPaginatedResult);

      await resolver.expenditures(
        { skip: 0, take: 10 },
        'comm-1',
        'cal-access',
      );

      expect(regionService.getExpenditures).toHaveBeenCalledWith(
        0,
        10,
        'comm-1',
        'cal-access',
      );
    });
  });

  describe('expenditure', () => {
    it('should return a single expenditure with amount as number', async () => {
      regionService.getExpenditure.mockResolvedValue(mockExpenditure);

      const result = await resolver.expenditure('1');

      expect(result).toEqual({
        ...mockExpenditure,
        amount: 1500,
        purposeDescription: undefined,
        expenditureCode: undefined,
        candidateName: undefined,
        propositionTitle: undefined,
        supportOrOppose: undefined,
      });
      expect(regionService.getExpenditure).toHaveBeenCalledWith('1');
    });

    it('should return null if expenditure not found', async () => {
      regionService.getExpenditure.mockResolvedValue(null);

      const result = await resolver.expenditure('nonexistent');

      expect(result).toBeNull();
    });
  });

  describe('independentExpenditures', () => {
    it('should return paginated independent expenditures', async () => {
      const mockPaginatedResult = {
        items: [mockIndependentExpenditure],
        total: 1,
        hasMore: false,
      };
      regionService.getIndependentExpenditures.mockResolvedValue(
        mockPaginatedResult,
      );

      const result = await resolver.independentExpenditures({
        skip: 0,
        take: 10,
      });

      expect(result).toEqual(mockPaginatedResult);
      expect(regionService.getIndependentExpenditures).toHaveBeenCalledWith(
        0,
        10,
        undefined,
        undefined,
        undefined,
      );
    });

    it('should filter by committeeId, supportOrOppose, and sourceSystem', async () => {
      const mockPaginatedResult = {
        items: [mockIndependentExpenditure],
        total: 1,
        hasMore: false,
      };
      regionService.getIndependentExpenditures.mockResolvedValue(
        mockPaginatedResult,
      );

      await resolver.independentExpenditures(
        { skip: 0, take: 10 },
        'comm-1',
        'support',
        'cal-access',
      );

      expect(regionService.getIndependentExpenditures).toHaveBeenCalledWith(
        0,
        10,
        'comm-1',
        'support',
        'cal-access',
      );
    });
  });

  describe('independentExpenditure', () => {
    it('should return a single independent expenditure with amount as number', async () => {
      regionService.getIndependentExpenditure.mockResolvedValue(
        mockIndependentExpenditure,
      );

      const result = await resolver.independentExpenditure('1');

      expect(result).toEqual({
        ...mockIndependentExpenditure,
        amount: 25000,
        candidateName: undefined,
        propositionTitle: undefined,
        electionDate: undefined,
        description: undefined,
      });
      expect(regionService.getIndependentExpenditure).toHaveBeenCalledWith('1');
    });

    it('should return null if independent expenditure not found', async () => {
      regionService.getIndependentExpenditure.mockResolvedValue(null);

      const result = await resolver.independentExpenditure('nonexistent');

      expect(result).toBeNull();
    });
  });

  describe('syncRegionData', () => {
    it('enqueues a job and returns without calling syncAll', async () => {
      const result = await resolver.syncRegionData();

      expect(result.jobId).toBe('job-uuid-1');
      expect(queueService.enqueue).toHaveBeenCalledTimes(1);
      expect(regionService.syncAll).not.toHaveBeenCalled();
      expect(pipelineJobService.markRunning).not.toHaveBeenCalled();
    });

    it('sets triggerSource MANUAL and passes args to the queue', async () => {
      await resolver.syncRegionData([DataTypeGQL.PROPOSITIONS]);

      expect(queueService.enqueue).toHaveBeenCalledWith(
        'region-sync',
        expect.objectContaining({ triggerSource: 'manual' }),
        expect.objectContaining({ jobId: 'job-uuid-1' }),
      );
    });

    it('creates the job row with matching id and bullmqJobId', async () => {
      await resolver.syncRegionData();

      const createCall = pipelineJobService.create.mock.calls[0][0];
      expect(createCall.id).toBeDefined();
      expect(createCall.bullmqJobId).toBe(createCall.id);
      expect(createCall.triggerSource).toBe('manual');
    });

    it('threads maxDocuments + resetWatermark into the job (backfill controls)', async () => {
      // syncRegionData(dataTypes, depth, regionId, maxReps, maxBills,
      //                maxDocuments, resetWatermark, ctx)
      await resolver.syncRegionData(
        [DataTypeGQL.MEETINGS],
        undefined,
        undefined,
        undefined,
        undefined,
        25,
        true,
      );

      expect(queueService.enqueue).toHaveBeenCalledWith(
        'region-sync',
        expect.objectContaining({ maxDocuments: 25, resetWatermark: true }),
        expect.anything(),
      );
      const createCall = pipelineJobService.create.mock.calls[0][0];
      expect(createCall.maxDocuments).toBe(25);
      expect(createCall.resetWatermark).toBe(true);
    });
  });

  // ==========================================
  // Legislative Action queries (issue #665)
  // ==========================================

  describe('representativeActivityStats', () => {
    const mockStats = {
      presentSessionDays: 18,
      totalSessionDays: 22,
      absenceDays: 4,
      amendments: 7,
      committeeHearings: 5,
      committeeReports: 12,
      resolutions: 1,
      votes: 0,
      speeches: 0,
    };

    it('returns stats for the given rep with default 90-day window', async () => {
      regionService.getRepresentativeActivityStats.mockResolvedValue(mockStats);

      const result = await resolver.representativeActivityStats('rep-1');

      expect(regionService.getRepresentativeActivityStats).toHaveBeenCalledWith(
        'rep-1',
        90,
      );
      expect(result.presentSessionDays).toBe(18);
      expect(result.amendments).toBe(7);
    });

    it('passes through a caller-supplied sinceDays window', async () => {
      regionService.getRepresentativeActivityStats.mockResolvedValue(mockStats);

      await resolver.representativeActivityStats('rep-1', 30);

      expect(regionService.getRepresentativeActivityStats).toHaveBeenCalledWith(
        'rep-1',
        30,
      );
    });
  });

  describe('representativeActivity', () => {
    const mockAction = {
      id: 'la-1',
      externalId: 'california-meetings-2026-04-28-0042',
      body: 'Assembly',
      date: new Date('2026-04-28T00:00:00Z'),
      actionType: 'amendment',
      position: null,
      text: "Author's amendments adopted in Committee on Health.",
      passageStart: 12347,
      passageEnd: 12521,
      rawSubject: 'AB 1897',
      representativeId: 'rep-1',
      propositionId: null,
      billId: null,
      committeeId: 'cmt-1',
      minutesId: 'min-1',
      minutesExternalId: 'california-meetings-2026-04-28',
    };

    it('returns paginated activity feed for the rep', async () => {
      regionService.getRepresentativeActivity.mockResolvedValue({
        items: [mockAction],
        total: 1,
        hasMore: false,
      });

      const result = await resolver.representativeActivity('rep-1');

      expect(regionService.getRepresentativeActivity).toHaveBeenCalledWith(
        expect.objectContaining({
          representativeId: 'rep-1',
          skip: 0,
          take: 10,
        }),
      );
      expect(result.total).toBe(1);
      expect(result.hasMore).toBe(false);
      expect(result.items[0]).toEqual(
        expect.objectContaining({
          id: 'la-1',
          actionType: 'amendment',
          rawSubject: 'AB 1897',
          minutesExternalId: 'california-meetings-2026-04-28',
          passageStart: 12347,
          passageEnd: 12521,
          // null fields are mapped to undefined for GraphQL nullability:
          position: undefined,
          propositionId: undefined,
        }),
      );
    });

    it('forwards actionTypes + includePresenceYes filters', async () => {
      regionService.getRepresentativeActivity.mockResolvedValue({
        items: [],
        total: 0,
        hasMore: false,
      });

      await resolver.representativeActivity(
        'rep-1',
        ['committee_hearing'],
        true,
        20,
        5,
      );

      expect(regionService.getRepresentativeActivity).toHaveBeenCalledWith({
        representativeId: 'rep-1',
        actionTypes: ['committee_hearing'],
        includePresenceYes: true,
        skip: 20,
        take: 5,
      });
    });
  });

  describe('minutesPassage', () => {
    it('returns the passage for an action with valid offsets', async () => {
      const mockPassage = {
        actionId: 'la-1',
        minutesExternalId: 'california-meetings-2026-04-28',
        body: 'Assembly',
        date: new Date('2026-04-28T00:00:00Z'),
        sourceUrl: 'https://example.com/journal.pdf',
        passageStart: 12347,
        passageEnd: 12521,
        passageText: 'Assembly Bill No. 1897, ...',
        sectionContext: '...preceding context...',
      };
      regionService.getMinutesPassage.mockResolvedValue(mockPassage);

      const result = await resolver.minutesPassage('la-1');

      expect(regionService.getMinutesPassage).toHaveBeenCalledWith('la-1');
      expect(result?.passageText).toBe('Assembly Bill No. 1897, ...');
      expect(result?.minutesExternalId).toBe('california-meetings-2026-04-28');
    });

    it('returns null when the action has no resolvable passage', async () => {
      regionService.getMinutesPassage.mockResolvedValue(null);

      const result = await resolver.minutesPassage('la-missing');
      expect(result).toBeNull();
    });
  });

  describe('committeeActivityStats', () => {
    const mockStats = {
      hearings: 7,
      reports: 43,
      amendments: 41,
      distinctBills: 28,
    };

    it('returns committee stats with default 90-day window', async () => {
      regionService.getCommitteeActivityStats.mockResolvedValue(mockStats);

      const result = await resolver.committeeActivityStats('cmt-1');

      expect(regionService.getCommitteeActivityStats).toHaveBeenCalledWith(
        'cmt-1',
        90,
      );
      expect(result.hearings).toBe(7);
      expect(result.distinctBills).toBe(28);
    });

    it('forwards a caller-supplied sinceDays window', async () => {
      regionService.getCommitteeActivityStats.mockResolvedValue(mockStats);

      await resolver.committeeActivityStats('cmt-1', 30);

      expect(regionService.getCommitteeActivityStats).toHaveBeenCalledWith(
        'cmt-1',
        30,
      );
    });
  });

  describe('committeeActivity', () => {
    const mockAction = {
      id: 'la-1',
      externalId: 'california-meetings-2026-04-28-0042',
      body: 'Assembly',
      date: new Date('2026-04-28T00:00:00Z'),
      actionType: 'committee_report',
      position: null,
      text: 'AB 1897: Do pass.',
      passageStart: 12347,
      passageEnd: 12521,
      rawSubject: 'AB 1897',
      representativeId: null,
      propositionId: null,
      billId: null,
      committeeId: 'cmt-1',
      minutesId: 'min-1',
      minutesExternalId: 'california-meetings-2026-04-28',
    };

    it('returns paginated activity feed for the committee', async () => {
      regionService.getCommitteeActivity.mockResolvedValue({
        items: [mockAction],
        total: 1,
        hasMore: false,
      });

      const result = await resolver.committeeActivity('cmt-1');

      expect(regionService.getCommitteeActivity).toHaveBeenCalledWith(
        expect.objectContaining({
          committeeId: 'cmt-1',
          skip: 0,
          take: 10,
        }),
      );
      expect(result.total).toBe(1);
      expect(result.items[0]).toEqual(
        expect.objectContaining({
          id: 'la-1',
          actionType: 'committee_report',
          rawSubject: 'AB 1897',
          committeeId: 'cmt-1',
        }),
      );
    });

    it('forwards actionTypes + pagination args', async () => {
      regionService.getCommitteeActivity.mockResolvedValue({
        items: [],
        total: 0,
        hasMore: false,
      });

      await resolver.committeeActivity('cmt-1', ['committee_hearing'], 20, 5);

      expect(regionService.getCommitteeActivity).toHaveBeenCalledWith({
        committeeId: 'cmt-1',
        actionTypes: ['committee_hearing'],
        skip: 20,
        take: 5,
      });
    });
  });

  describe('billActivity (#666)', () => {
    const mockBillAction = {
      id: 'la-2',
      externalId: 'california-weekly-2026-04-28-0007',
      body: 'Assembly',
      date: new Date('2026-04-28T00:00:00Z'),
      actionType: 'engrossment',
      position: null,
      text: 'AB 1897 — Ordered to the Senate.',
      passageStart: 4200,
      passageEnd: 4280,
      rawSubject: 'AB 1897',
      representativeId: null,
      propositionId: null,
      billId: 'bill-ab1897',
      committeeId: null,
      minutesId: 'min-2',
      minutesExternalId: 'california-weekly-2026-04-28',
    };

    it('returns paginated activity feed for the bill', async () => {
      regionService.getBillActivity.mockResolvedValue({
        items: [mockBillAction],
        total: 1,
        hasMore: false,
      });

      const result = await resolver.billActivity('bill-ab1897');

      expect(regionService.getBillActivity).toHaveBeenCalledWith(
        expect.objectContaining({
          billId: 'bill-ab1897',
          skip: 0,
          take: 10,
        }),
      );
      expect(result.total).toBe(1);
      expect(result.items[0]).toEqual(
        expect.objectContaining({
          id: 'la-2',
          actionType: 'engrossment',
          billId: 'bill-ab1897',
          rawSubject: 'AB 1897',
        }),
      );
    });

    it('forwards actionTypes + pagination args', async () => {
      regionService.getBillActivity.mockResolvedValue({
        items: [],
        total: 0,
        hasMore: false,
      });

      await resolver.billActivity(
        'bill-ab1897',
        ['engrossment', 'enrollment'],
        20,
        5,
      );

      expect(regionService.getBillActivity).toHaveBeenCalledWith({
        billId: 'bill-ab1897',
        actionTypes: ['engrossment', 'enrollment'],
        skip: 20,
        take: 5,
      });
    });
  });

  // ==========================================
  // legislativeCommittees query — nameFilter (#672)
  // ==========================================

  describe('legislativeCommittees', () => {
    const mockResult = {
      items: [
        {
          id: 'cmt-1',
          externalId: 'assembly:health',
          name: 'Health',
          chamber: 'Assembly',
          url: null,
          description: null,
          memberCount: 10,
        },
      ],
      total: 1,
      hasMore: false,
    };

    it('forwards skip + take + chamber to the service', async () => {
      regionService.listLegislativeCommittees.mockResolvedValue(mockResult);

      await resolver.legislativeCommittees({ skip: 0, take: 10 }, 'Assembly');

      expect(regionService.listLegislativeCommittees).toHaveBeenCalledWith({
        skip: 0,
        take: 10,
        chamber: 'Assembly',
        nameFilter: undefined,
      });
    });

    it('forwards a nameFilter substring to the service', async () => {
      regionService.listLegislativeCommittees.mockResolvedValue(mockResult);

      await resolver.legislativeCommittees(
        { skip: 0, take: 200 },
        undefined,
        'Veterans',
      );

      expect(regionService.listLegislativeCommittees).toHaveBeenCalledWith({
        skip: 0,
        take: 200,
        chamber: undefined,
        nameFilter: 'Veterans',
      });
    });
  });

  describe('refreshBoundaries (#1122 — async enqueue)', () => {
    it('enqueues a boundaries job and returns it, without running the load in the request', async () => {
      const result = await resolver.refreshBoundaries(undefined, {
        req: { user: { id: 'admin-1' } },
      });

      expect(result.jobId).toBe('job-uuid-1');
      expect(queueService.enqueue).toHaveBeenCalledTimes(1);
      // The load now runs in the region-worker off the request path.
      expect(pipelineJobService.markRunning).not.toHaveBeenCalled();
      expect(regionService.syncAll).not.toHaveBeenCalled();
    });

    it('enqueues dataTypes=[boundaries], MANUAL trigger, force=false by default', async () => {
      await resolver.refreshBoundaries(undefined, {
        req: { user: { id: 'admin-1' } },
      });

      expect(queueService.enqueue).toHaveBeenCalledWith(
        'region-sync',
        expect.objectContaining({
          triggerSource: 'manual',
          dataTypes: ['boundaries'],
          force: false,
        }),
        expect.objectContaining({ jobId: 'job-uuid-1' }),
      );
      const createCall = pipelineJobService.create.mock.calls[0][0];
      expect(createCall.dataTypes).toEqual(['boundaries']);
      expect(createCall.bullmqJobId).toBe(createCall.id);
      expect(createCall.enqueuedBy).toBe('admin-1');
    });

    it('threads force=true onto the job data', async () => {
      await resolver.refreshBoundaries(true, {
        req: { user: { id: 'admin-1' } },
      });

      expect(queueService.enqueue).toHaveBeenCalledWith(
        'region-sync',
        expect.objectContaining({ force: true, dataTypes: ['boundaries'] }),
        expect.anything(),
      );
    });

    it('tolerates a missing user id on the context', async () => {
      const result = await resolver.refreshBoundaries(false, undefined);

      expect(result.jobId).toBe('job-uuid-1');
      const createCall = pipelineJobService.create.mock.calls[0][0];
      expect(createCall.enqueuedBy).toBeUndefined();
    });
  });

  describe('updateRegionPlugin (#886)', () => {
    const pluginRow = {
      name: 'california',
      displayName: 'California',
      version: '1.0.0',
      enabled: true,
      cascadedCount: 0,
    };

    it('forwards cascade=true to the service', async () => {
      regionService.setRegionPluginEnabled.mockResolvedValue({
        ...pluginRow,
        cascadedCount: 58,
      });

      const result = await resolver.updateRegionPlugin(
        'california',
        true,
        true,
      );

      expect(regionService.setRegionPluginEnabled).toHaveBeenCalledWith(
        'california',
        true,
        true,
      );
      expect(result.cascadedCount).toBe(58);
    });

    it('forwards cascade=false (default single-row path) to the service', async () => {
      regionService.setRegionPluginEnabled.mockResolvedValue(pluginRow);

      await resolver.updateRegionPlugin('california', false, false);

      expect(regionService.setRegionPluginEnabled).toHaveBeenCalledWith(
        'california',
        false,
        false,
      );
    });

    // #1607: a county enabled after the first boundary load got no districts
    // until someone forced a full refresh.
    it('enqueues an unforced boundary load when a plugin is enabled', async () => {
      regionService.setRegionPluginEnabled.mockResolvedValue(pluginRow);

      await resolver.updateRegionPlugin('california-alameda', true, false, {
        req: { user: { id: 'admin-1' } },
      });

      expect(queueService.enqueue).toHaveBeenCalledTimes(1);
      const [, data] = queueService.enqueue.mock.calls[0];
      expect(data).toMatchObject({ dataTypes: ['boundaries'], force: false });
      expect(pipelineJobService.create.mock.calls[0][0].enqueuedBy).toBe(
        'admin-1',
      );
    });

    // #1600: a county enabled or disabled appears on, or leaves, the
    // sources pages, which are cached for hours.
    it('drops the cached data sources when a plugin is enabled or disabled', async () => {
      regionService.setRegionPluginEnabled.mockResolvedValue(pluginRow);

      await resolver.updateRegionPlugin('california-alameda', false, false);

      expect(dataSourcesQuery.invalidate).toHaveBeenCalledTimes(1);
    });

    it('enqueues nothing when a plugin is disabled', async () => {
      regionService.setRegionPluginEnabled.mockResolvedValue(pluginRow);

      await resolver.updateRegionPlugin('california-alameda', false, false);

      expect(queueService.enqueue).not.toHaveBeenCalled();
    });

    it('still returns the enabled plugin when the boundary load cannot be enqueued', async () => {
      regionService.setRegionPluginEnabled.mockResolvedValue(pluginRow);
      queueService.enqueue.mockRejectedValueOnce(new Error('redis down'));

      const result = await resolver.updateRegionPlugin(
        'california-alameda',
        true,
        false,
      );

      expect(result).toEqual(pluginRow);
    });
  });

  describe('search (#1153)', () => {
    it('forwards regionSearch to the domain service', async () => {
      const page = {
        items: [],
        total: 0,
        hasMore: false,
        billCount: 0,
        propositionCount: 0,
      };
      regionService.searchRegion = jest.fn().mockResolvedValue(page);

      const result = await resolver.regionSearch(
        { skip: 0, take: 10 },
        { query: 'wildfire' },
        undefined,
      );

      expect(regionService.searchRegion).toHaveBeenCalledWith(
        'wildfire',
        undefined,
        0,
        10,
      );
      expect(result).toBe(page);
    });

    it('clamps regionSearchSuggest take to [1, 10]', async () => {
      await resolver.regionSearchSuggest({ query: 'ab 12' }, 50);
      expect(searchSuggest).toHaveBeenLastCalledWith('ab 12', 10);

      await resolver.regionSearchSuggest({ query: 'ab 12' }, 0);
      expect(searchSuggest).toHaveBeenLastCalledWith('ab 12', 1);
    });

    it('passes search and filters through the propositions query', async () => {
      regionService.getPropositions.mockResolvedValue({
        items: [],
        total: 0,
        hasMore: false,
      });

      await resolver.propositions(
        { skip: 0, take: 10 },
        { search: 'wildfire' },
        undefined,
        2026,
      );

      expect(regionService.getPropositions).toHaveBeenCalledWith(
        0,
        10,
        'wildfire',
        undefined,
        2026,
        undefined,
      );
    });
  });

  describe('cancelRegionSync — fanned-out requests (S2)', () => {
    it("cancels a request's children with it and drops those still waiting", async () => {
      pipelineJobService.cancel.mockResolvedValue(true);
      pipelineJobService.cancelChildren.mockResolvedValue([
        'parent-1-bills',
        'parent-1-meetings',
      ]);
      pipelineJobService.findQueueLink.mockResolvedValue({
        bullmqJobId: 'parent-1',
        parentJobId: null,
      });

      await expect(resolver.cancelRegionSync('parent-1')).resolves.toBe(true);

      expect(pipelineJobService.cancelChildren).toHaveBeenCalledWith(
        'parent-1',
        'cancelled by an administrator',
      );
      expect(
        queueService.removeJobIfPending.mock.calls.map(([, id]) => id),
      ).toEqual(['parent-1', 'parent-1-bills', 'parent-1-meetings']);
    });

    it('settles the parent when one child is cancelled on its own', async () => {
      pipelineJobService.cancel.mockResolvedValue(true);
      pipelineJobService.cancelChildren.mockResolvedValue([]);
      pipelineJobService.findQueueLink.mockResolvedValue({
        bullmqJobId: 'parent-1-bills',
        parentJobId: 'parent-1',
      });

      // By row id: a child's row id is a uuid, its queue id is not.
      await resolver.cancelRegionSync('child-row-uuid');

      expect(pipelineJobService.settleParent).toHaveBeenCalledWith('parent-1');
      expect(queueService.removeJobIfPending).toHaveBeenCalledWith(
        expect.any(String),
        'parent-1-bills',
      );
    });

    it('touches nothing else when the job had already finished', async () => {
      pipelineJobService.cancel.mockResolvedValue(false);
      pipelineJobService.cancelChildren.mockResolvedValue([]);

      await expect(resolver.cancelRegionSync('done')).resolves.toBe(false);

      expect(queueService.removeJobIfPending).not.toHaveBeenCalled();
    });

    it('still cancels the open children of a request that closed early', async () => {
      // A fan-out that failed part-way closes the request FAILED while the
      // children it did enqueue still run.
      pipelineJobService.cancel.mockResolvedValue(false);
      pipelineJobService.cancelChildren.mockResolvedValue(['parent-1-bills']);
      pipelineJobService.findQueueLink.mockResolvedValue({
        bullmqJobId: 'parent-1',
        parentJobId: null,
      });

      await expect(resolver.cancelRegionSync('parent-1')).resolves.toBe(true);

      expect(
        queueService.removeJobIfPending.mock.calls.map(([, id]) => id),
      ).toEqual(['parent-1-bills']);
    });
  });
});

describe('publicCommentOf (#1495)', () => {
  const row = {
    id: 'm1',
    externalId: 'example-1',
    title: 'Board of Supervisors',
    body: 'Board of Supervisors',
    scheduledAt: new Date('2027-01-05T17:00:00Z'),
    location: null,
    agendaUrl: 'https://meetings.example.gov/agenda/1.pdf',
    videoUrl: null,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-06T00:00:00Z'),
    publicComment: 'PUBLIC COMMENT: Speak in person or write to the clerk.',
    publicCommentRetrievedAt: new Date('2026-12-06T10:00:00Z'),
  };

  const BEFORE = new Date('2027-01-01T00:00:00Z');

  it('cites the passage to the agenda it was read from', () => {
    expect(publicCommentOf(row, BEFORE)).toEqual({
      text: 'PUBLIC COMMENT: Speak in person or write to the clerk.',
      sourceUrl: 'https://meetings.example.gov/agenda/1.pdf',
      retrievedAt: new Date('2026-12-06T10:00:00Z'),
      language: null,
    });
  });

  it("carries the agendas' language where the query knows it", () => {
    expect(
      publicCommentOf({ ...row, publicCommentLanguage: 'en' }, BEFORE)
        ?.language,
    ).toBe('en');
  });

  it.each([
    ['no passage', { publicComment: null }],
    ['no date it was read', { publicCommentRetrievedAt: null }],
    ['no agenda to cite', { agendaUrl: null }],
  ])('is null with %s', (_name, change) => {
    expect(publicCommentOf({ ...row, ...change }, BEFORE)).toBeNull();
  });

  it('is null once the meeting has begun: its instructions were for taking part', () => {
    expect(publicCommentOf(row, new Date('2027-01-05T17:00:01Z'))).toBeNull();
  });

  it('reads dates that came through the region cache as strings', () => {
    const cached = {
      ...row,
      scheduledAt: '2027-01-05T17:00:00.000Z',
      publicCommentRetrievedAt: '2026-12-06T10:00:00.000Z',
    } as unknown as typeof row;
    expect(publicCommentOf(cached, BEFORE)?.retrievedAt).toEqual(
      new Date('2026-12-06T10:00:00Z'),
    );
  });
});
