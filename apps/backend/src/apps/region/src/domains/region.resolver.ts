import {
  Args,
  Context,
  Extensions,
  ID,
  Int,
  Mutation,
  Query,
  Resolver,
} from '@nestjs/graphql';
import { Logger, UseGuards } from '@nestjs/common';
import { randomUUID } from 'crypto';
import {
  GqlContext,
  getUserFromContext,
} from 'src/common/utils/graphql-context';
import { AuthGuard } from 'src/common/guards/auth.guard';
import { Public } from 'src/common/decorators/public.decorator';
import { SkipAudit } from 'src/common/decorators/audit.decorator';
import { JurisdictionsByIdsArgs } from './dto/locate-jurisdictions.input';
import { Roles } from 'src/common/decorators/roles.decorator';
import { Role } from 'src/common/enums/role.enum';
import { PaginationArgs } from 'src/common/dto/pagination.args';
import {
  RegionDomainService,
  RepresentativeRecord,
  mapPropositionRecord,
} from './region.service';
import { representativeProvenance } from './ai-provenance';
import {
  RegionInfoModel,
  RegionPluginModel,
  DataTypeGQL,
  SyncDepthGQL,
} from './models/region-info.model';
import {
  RegionSyncJobModel,
  ScheduledSyncJobModel,
} from './models/pipeline-job.model';
import { PipelineJobService } from './pipeline-job.service';
import {
  QueueService,
  REGION_SYNC_QUEUE,
  TRIGGER_SOURCE,
} from '@opuspopuli/queue-provider';
import type { RegionSyncJobData } from '@opuspopuli/queue-provider';
import {
  PropositionModel,
  PaginatedPropositions,
  PropositionStatusGQL,
} from './models/proposition.model';
import {
  PaginatedRegionSearchModel,
  SearchResultType,
  SearchSuggestionModel,
} from './models/region-search.model';
import { RegionSearchService } from './region-search.service';
import {
  OptionalSearchArgs,
  RegionSearchQueryArgs,
} from './dto/region-search.args';
import { PropositionFundingModel } from './models/proposition-funding.model';
import { RepresentativeFundingModel } from './models/representative-funding.model';
import {
  MeetingModel,
  PaginatedMeetings,
  PublicCommentModel,
} from './models/meeting.model';
import { ClaimBackfillResultModel } from './models/claim-backfill.model';
import {
  ReconciliationSummaryModel,
  SupersedeAmendmentsResultModel,
} from './models/post-sync-steps.model';
import { MinutesModel, PaginatedMinutes } from './models/minutes.model';
import {
  BioClaimModel,
  CommitteeAssignmentModel,
  ContactInfoModel,
  RepresentativeModel,
  PaginatedRepresentatives,
} from './models/representative.model';
import { CommitteeModel, PaginatedCommittees } from './models/committee.model';
import {
  ContributionModel,
  PaginatedContributions,
} from './models/contribution.model';
import {
  ExpenditureModel,
  PaginatedExpenditures,
} from './models/expenditure.model';
import {
  IndependentExpenditureModel,
  PaginatedIndependentExpenditures,
} from './models/independent-expenditure.model';
import {
  LegislativeCommitteeDetailModel,
  PaginatedLegislativeCommittees,
} from './models/legislative-committee.model';
import {
  LegislativeActionModel,
  RepresentativeActivityStatsModel,
  CommitteeActivityStatsModel,
  PaginatedLegislativeActions,
  MinutesPassageModel,
} from './models/legislative-action.model';
import {
  BillModel,
  PaginatedBillsModel,
  BillLifecycle,
} from './models/bill.model';
import {
  JurisdictionModel,
  UserJurisdictionModel,
} from './models/jurisdiction.model';
import { CountyThresholdQueryService } from './county-threshold-query.service';
import { CountyGovernmentsQueryService } from './county-governments-query.service';
import { CountyStatisticsQueryService } from './county-statistics-query.service';
import { DataSourcesQueryService } from './data-sources-query.service';
import { RegionDataSourcesModel } from './models/data-sources.model';
import { StateLegislatureQueryService } from './state-legislature-query.service';
import { StateLegislatureModel } from './models/state-legislature.model';
import {
  CountyStatisticLayerModel,
  CountyStatisticModel,
} from './models/county-statistic.model';
import { CountyGovernmentsModel } from './models/county-governments.model';
import { CountyBoardModel } from './models/county-board.model';
import { CountyMeasuresModel } from './models/county-measures.model';
import { NextElectionModel } from './models/next-election.model';
import { MeetingsCountModel } from './models/meetings-count.model';
import {
  CountyFipsArgs,
  CountyMeasuresArgs,
  CountyStatisticMetricArgs,
  MeetingsCountArgs,
  UpcomingMeetingsArgs,
} from './dto/county-fips.args';
import {
  CountyThresholdModel,
  StatewideInitiativeModel,
} from './models/county-threshold.model';
import { toPublicContribution } from './region-query.service';
import { committeeCandidateFields } from './committee-candidate-display';

/** A meeting row as the API serves it: absent rather than null fields. */
export function toMeetingModel(
  row: MeetingRow,
  now: Date = new Date(),
): MeetingModel {
  return {
    ...row,
    location: row.location ?? undefined,
    agendaUrl: row.agendaUrl ?? undefined,
    videoUrl: row.videoUrl ?? undefined,
    publicComment: publicCommentOf(row, now),
  };
}

/**
 * A meeting's public-comment passage (#1495), cited to its agenda. Null
 * without the passage, without the agenda it would be cited to, or once the
 * meeting has begun: instructions for taking part (a webinar ID, a password)
 * are for a meeting still to come. Rows may come through the region cache,
 * so dates are read whether they're dates or strings.
 */
export function publicCommentOf(
  row: MeetingRow,
  now: Date = new Date(),
): PublicCommentModel | null {
  const { publicComment, publicCommentRetrievedAt, agendaUrl } = row;
  if (typeof publicComment !== 'string' || publicComment === '') return null;
  if (!publicCommentRetrievedAt || !agendaUrl) return null;
  if (new Date(row.scheduledAt) < now) return null;
  return {
    text: publicComment,
    sourceUrl: agendaUrl,
    retrievedAt: new Date(publicCommentRetrievedAt),
    language: row.publicCommentLanguage ?? null,
  };
}

/** The meeting columns the API serves. */
type MeetingRow = Omit<
  MeetingModel,
  'location' | 'agendaUrl' | 'videoUrl' | 'publicComment'
> & {
  location?: string | null;
  agendaUrl?: string | null;
  videoUrl?: string | null;
  // A row's column; `getMeetings` is typed as models while it returns rows.
  publicComment?: string | PublicCommentModel | null;
  publicCommentRetrievedAt?: Date | null;
  /** From the region's config, where the query knows the county (#1495). */
  publicCommentLanguage?: string | null;
};

/**
 * Region Resolver
 *
 * GraphQL API for region civic data.
 */
@Resolver()
export class RegionResolver {
  private readonly logger = new Logger(RegionResolver.name);

  constructor(
    private readonly regionService: RegionDomainService,
    private readonly pipelineJobService: PipelineJobService,
    private readonly queueService: QueueService,
    private readonly countyThresholdQuery: CountyThresholdQueryService,
    private readonly searchService: RegionSearchService,
    private readonly countyGovernmentsQuery: CountyGovernmentsQueryService,
    private readonly countyStatisticsQuery: CountyStatisticsQueryService,
    private readonly stateLegislatureQuery: StateLegislatureQueryService,
    private readonly dataSourcesQuery: DataSourcesQueryService,
  ) {}

  /**
   * Get region information, including merged civics data for the active region.
   */
  @Public()
  @Query(() => RegionInfoModel)
  async regionInfo(): Promise<RegionInfoModel> {
    const info = this.regionService.getRegionInfo();
    const [civics, government] = await Promise.all([
      this.regionService.getCivicsData(info.id),
      this.regionService.getGovernmentNames(info.id),
    ]);
    return { ...info, civics: civics ?? undefined, government };
  }

  /**
   * Signature thresholds for a county initiative, every county, cheapest first.
   *
   * Public on purpose. This backs the landing page, whose entire argument is
   * that a citizen can see what their county requires without an account —
   * putting it behind a session would defeat the page it exists for.
   *
   * Public records only: votes cast, registration, population, and the source
   * each figure came from. It must never join to user, signup or activation
   * data (epic #1105, criterion 9).
   *
   * Geometry is not served here: the map's shapes are published as static
   * files (#1498), so this stays small.
   */
  @Public()
  @Query(() => [CountyThresholdModel], {
    description:
      "County initiative signature thresholds under each county's region rule, ordered by signatures required (fewest first).",
  })
  async countyThresholds(): Promise<CountyThresholdModel[]> {
    return this.countyThresholdQuery.findAll();
  }

  /**
   * The state's own initiative requirements (#1559), beside which a county's
   * reads as small. Public, from the same records as `countyThresholds`.
   */
  @Public()
  @Query(() => StatewideInitiativeModel, {
    nullable: true,
    description:
      "The signatures a statewide initiative statute and constitutional amendment need, under the enabled state region's rule. Null where it declares none.",
  })
  async statewideInitiative(): Promise<StatewideInitiativeModel | null> {
    return this.countyThresholdQuery.statewide();
  }

  /**
   * All registered region plugins (state, county, federal).
   * Includes parentRegionId and fipsCode for hierarchy traversal.
   */
  @Public()
  @Query(() => [RegionPluginModel])
  @Extensions({ complexity: 5 })
  async regionPlugins(): Promise<RegionPluginModel[]> {
    return this.regionService.listRegionPlugins();
  }

  /**
   * Look up a region plugin by its Census FIPS code.
   * Used to resolve a user's county jurisdiction to a region plugin.
   */
  @Public()
  @Query(() => RegionPluginModel, { nullable: true })
  async regionPluginByFipsCode(
    @Args('fipsCode') fipsCode: string,
  ): Promise<RegionPluginModel | null> {
    return this.regionService.getRegionPluginByFipsCode(fipsCode);
  }

  /**
   * Get paginated propositions, optionally filtered by status /
   * election year and/or full-text searched (#1153). With `search`,
   * ordering switches to relevance (ts_rank).
   */
  @Public()
  @Query(() => PaginatedPropositions)
  @Extensions({ complexity: 15 }) // Paginated list query
  async propositions(
    @Args() { skip, take }: PaginationArgs,
    @Args() { search }: OptionalSearchArgs = {},
    @Args({ name: 'status', type: () => PropositionStatusGQL, nullable: true })
    status?: PropositionStatusGQL,
    @Args({ name: 'electionYear', type: () => Int, nullable: true })
    electionYear?: number,
    @Args({ name: 'regionPluginName', type: () => String, nullable: true })
    regionPluginName?: string,
  ): Promise<PaginatedPropositions> {
    return this.regionService.getPropositions(
      skip,
      take,
      search,
      status,
      electionYear,
      regionPluginName,
    );
  }

  /**
   * Unified full-text search across bills and propositions (#1153).
   * Rank-merged; per-item ts_headline snippet with plain-text markers
   * the frontend maps to <mark>. Deliberately uncached — see
   * RegionSearchService.
   */
  @Public()
  @Query(() => PaginatedRegionSearchModel)
  // Priced by page size AND child selection: a flat cost would let one
  // document alias 40 copies of the query under the 1000 cap while the
  // union subtree (votes, coAuthors, …) rode free. take=10 with a modest
  // selection costs ~100+; take=100 permits at most one per document.
  @Extensions({
    complexity: (opts: { args: { take?: number }; childComplexity: number }) =>
      (opts.args.take ?? 10) * (opts.childComplexity + 5),
  })
  async regionSearch(
    @Args() { skip, take }: PaginationArgs,
    @Args() { query }: RegionSearchQueryArgs,
    @Args({ name: 'type', type: () => SearchResultType, nullable: true })
    type?: SearchResultType,
  ): Promise<PaginatedRegionSearchModel> {
    return this.regionService.searchRegion(query, type, skip, take);
  }

  /**
   * Typeahead suggestions for the header search (#1153). Measure-number
   * queries ("ab 12") return DIRECT jump rows first.
   */
  @Public()
  @Query(() => [SearchSuggestionModel])
  @Extensions({
    complexity: (opts: { args: { take?: number } }) =>
      10 + (opts.args.take ?? 8),
  })
  async regionSearchSuggest(
    @Args() { query }: RegionSearchQueryArgs,
    @Args({ name: 'take', type: () => Int, nullable: true, defaultValue: 8 })
    take: number = 8,
  ): Promise<SearchSuggestionModel[]> {
    return this.searchService.suggest(query, Math.min(Math.max(take, 1), 10));
  }

  /**
   * Get a single proposition by ID
   */
  @Public()
  @Query(() => PropositionModel, { nullable: true })
  async proposition(
    @Args({ name: 'id', type: () => ID }) id: string,
  ): Promise<PropositionModel | null> {
    const result = await this.regionService.getProposition(id);
    if (!result) return null;
    return mapPropositionRecord(result);
  }

  /**
   * Aggregated campaign-finance totals for a single proposition. Public
   * so the proposition detail page can render the funding section without
   * authentication. Returns null when no funding has been linked to the
   * proposition (the resolver uses the model's nullable mapping; the
   * service itself returns an all-zeros shape when the proposition exists
   * but has no positions or IEs yet).
   */
  @Public()
  @Query(() => PropositionFundingModel, { nullable: true })
  // Raised from 25 with the #991 basis: a cache miss now runs the three
  // disclosure aggregates per side on top of the existing fan-out. The
  // 1000-point budget admits ~22 aliased copies of this field in one
  // unauthenticated request rather than ~40.
  @Extensions({ complexity: 45 })
  async propositionFunding(
    @Args({ name: 'propositionId', type: () => ID }) propositionId: string,
  ): Promise<PropositionFundingModel | null> {
    const funding =
      await this.regionService.getPropositionFunding(propositionId);
    if (!funding) return null;
    return funding as unknown as PropositionFundingModel;
  }

  @Public()
  @Query(() => RepresentativeFundingModel, { nullable: true })
  // Raised from 25 with the #991 basis — one side rather than two, so a
  // smaller increase than `propositionFunding` above.
  @Extensions({ complexity: 35 })
  async representativeFunding(
    @Args({ name: 'id', type: () => ID }) id: string,
  ): Promise<RepresentativeFundingModel | null> {
    const funding = await this.regionService.getRepresentativeFunding(id);
    if (!funding) return null;
    return funding as unknown as RepresentativeFundingModel;
  }

  /**
   * Regenerate AI analysis for a single proposition (admin only).
   * Forces a fresh LLM run regardless of cached prompt hash. Useful
   * after a prompt-template revision or to recover a malformed analysis.
   * Returns the updated proposition.
   */
  @Mutation(() => PropositionModel, { nullable: true })
  @UseGuards(AuthGuard)
  @Roles(Role.Admin)
  @Extensions({ complexity: 50 })
  async regeneratePropositionAnalysis(
    @Args({ name: 'id', type: () => ID }) id: string,
  ): Promise<PropositionModel | null> {
    await this.regionService.regeneratePropositionAnalysis(id);
    const result = await this.regionService.getProposition(id);
    if (!result) return null;
    return mapPropositionRecord(result);
  }

  /**
   * Enqueue AI-synopsis (re)generation for existing minutes rows (#813).
   * Async — returns the number of jobs enqueued; the minutes-summary worker
   * fans out. Use to backfill the corpus or re-run after a prompt revision.
   */
  @Mutation(() => Int)
  @UseGuards(AuthGuard)
  @Roles(Role.Admin)
  @Extensions({ complexity: 50 })
  async regenerateMinutesSummaries(
    @Args({ name: 'body', type: () => String, nullable: true }) body?: string,
    @Args({ name: 'limit', type: () => Int, nullable: true }) limit?: number,
  ): Promise<number> {
    return this.regionService.regenerateMinutesSummaries(body, limit);
  }

  /**
   * Backfill proposition summaries from the Legislative Counsel's Digest
   * already stored on `fullText` (#1261). Returns how many were written.
   *
   * Exists because the sync path can only repair a measure its source still
   * lists. Five Secretary of State measures were dropped from the
   * qualified-ballot-measures page when it rolled to the next election cycle;
   * they are real measures, they still have rows, and re-syncing will never
   * touch them again. This reads their digest from the database instead.
   *
   * Safe to re-run: only a blank or title-echo summary is replaced, so a
   * genuine Attorney General title-and-summary is never overwritten and a
   * second run finds nothing to do.
   */
  /**
   * Backfill the three legacy claim blobs into the evidence graph (#1294).
   *
   * Every citation passes through the verify-or-snap gate — the only way
   * `evidence.state` is ever set — so this cannot launder unchecked claims
   * into a table called `evidence`.
   *
   * **Expect a large `unverified` population.** 528 of the 1,497 stored claims
   * are proposition offsets and not one carries a quote, so roughly 2%
   * anchoring is the honest outcome on the contract #1212 measured. Minutes is
   * the family that can genuinely verify: all 218 of its claims quote their
   * source verbatim. A uniformly high number here would mean the gate was
   * skipped.
   *
   * Safe to re-run: `recordClaims` replaces a subject's claims rather than
   * appending, so a second run converges on the same rows.
   *
   * `limit` caps rows **per family**, not in total, so `limit: 10` reads up to
   * ten propositions, ten minutes and ten representatives. It exists to
   * rehearse a run and to bound one: the whole current corpus takes about a
   * second, but this is a synchronous mutation, so a corpus two orders of
   * magnitude larger would want chunking rather than a single call.
   *
   * `failed` in the result is the number of rows that threw and were skipped.
   * Check it: the distribution is a query over what was stored, so it looks
   * exactly as complete after a partial run as after a whole one.
   */
  @Mutation(() => ClaimBackfillResultModel)
  @UseGuards(AuthGuard)
  @Roles(Role.Admin)
  @Extensions({ complexity: 100 })
  async backfillClaims(
    @Args({ name: 'limit', type: () => Int, nullable: true }) limit?: number,
  ): Promise<ClaimBackfillResultModel> {
    return this.regionService.backfillClaims(limit);
  }

  @Mutation(() => Int)
  @UseGuards(AuthGuard)
  @Roles(Role.Admin)
  @Extensions({ complexity: 50 })
  async backfillPropositionSummaries(
    @Args({ name: 'limit', type: () => Int, nullable: true }) limit?: number,
  ): Promise<number> {
    return this.regionService.backfillPropositionSummaries(limit);
  }

  /**
   * Re-run filing reconciliation without a full sync (#1000).
   *
   * `filing_reconciliations` is written only by the post-sync chain, whose sole
   * entry point is a ~15h `syncRegionData`. So a reconciliation-logic change
   * leaves the stored verdicts stale until someone spends that, and #1000
   * measured the cost of exactly that: `OVER_ITEMIZED` served at 7,140 when the
   * truth was 515. #1376 made it live again by changing how `amend_id` is
   * compared.
   *
   * Idempotent — one set-based statement upserting on `filing_id` — so a
   * re-run converges and a timed-out call can simply be retried.
   *
   * **Requires an already-synced and already-linked corpus**; reconciliation
   * reads `committee_id` and runs last in the sync chain for that reason. It
   * corrects derived verdicts; it does not ingest.
   */
  @Mutation(() => ReconciliationSummaryModel)
  @UseGuards(AuthGuard)
  @Roles(Role.Admin)
  @Extensions({ complexity: 100 })
  async reconcileFilings(): Promise<ReconciliationSummaryModel> {
    return this.regionService.reconcileFilings();
  }

  /**
   * Supersede amended filings, then re-reconcile, without a full sync (#1000).
   *
   * Reconciliation is always re-run in the same call and there is no flag to
   * skip it: supersession is the one step that can invalidate every stored
   * verdict, so letting it run alone is how the 14x overstatement above
   * happened. One extra statement against a known-wrong fault count is not a
   * trade worth offering.
   *
   * Deletes only rows a higher `amend_id` already supersedes, batched at 25,000
   * to bound WAL and lock duration, and idempotent — a second run finds nothing
   * left to supersede.
   */
  @Mutation(() => SupersedeAmendmentsResultModel)
  @UseGuards(AuthGuard)
  @Roles(Role.Admin)
  @Extensions({ complexity: 100 })
  async supersedeAmendments(): Promise<SupersedeAmendmentsResultModel> {
    return this.regionService.supersedeAmendments();
  }

  /**
   * Get paginated meetings
   */
  @Public()
  @Query(() => PaginatedMeetings)
  @Extensions({ complexity: 15 }) // Paginated list query
  async meetings(
    @Args() { skip, take }: PaginationArgs,
    @Args({ name: 'body', type: () => String, nullable: true }) body?: string,
  ): Promise<PaginatedMeetings> {
    const page = await this.regionService.getMeetings(skip, take, body);
    return { ...page, items: page.items.map((row) => toMeetingModel(row)) };
  }

  /**
   * Get a single meeting by ID
   */
  @Public()
  @Query(() => MeetingModel, { nullable: true })
  async meeting(
    @Args({ name: 'id', type: () => ID }) id: string,
  ): Promise<MeetingModel | null> {
    const result = await this.regionService.getMeeting(id);
    return result ? toMeetingModel(result) : null;
  }

  /**
   * Get paginated meeting minutes / journals with AI synopsis + claims (#813).
   */
  @Public()
  @Query(() => PaginatedMinutes)
  @Extensions({ complexity: 15 }) // Paginated list query
  async minutesList(
    @Args() { skip, take }: PaginationArgs,
    @Args({ name: 'body', type: () => String, nullable: true }) body?: string,
  ): Promise<PaginatedMinutes> {
    return this.regionService.getMinutes(skip, take, body);
  }

  /**
   * Get a single minutes document (with synopsis + claims) by ID (#813).
   */
  @Public()
  @Query(() => MinutesModel, { nullable: true })
  async minutes(
    @Args({ name: 'id', type: () => ID }) id: string,
  ): Promise<MinutesModel | null> {
    return this.regionService.getMinutesById(id);
  }

  /**
   * Get paginated representatives
   */
  @Public()
  @Query(() => PaginatedRepresentatives)
  @Extensions({ complexity: 15 }) // Paginated list query
  async representatives(
    @Args() { skip, take }: PaginationArgs,
    @Args({ name: 'chamber', nullable: true }) chamber?: string,
  ): Promise<PaginatedRepresentatives> {
    return this.regionService.getRepresentatives(skip, take, chamber);
  }

  /**
   * Get a single representative by ID
   */
  @Public()
  @Query(() => RepresentativeModel, { nullable: true })
  async representative(
    @Args({ name: 'id', type: () => ID }) id: string,
  ): Promise<RepresentativeModel | null> {
    const result = await this.regionService.getRepresentative(id);
    if (!result) return null;

    // Resolve each JSONB committee entry to its LegislativeCommittee.id
    // so the frontend can render a link into the committee detail page.
    const rawCommittees =
      (result.committees as unknown as CommitteeAssignmentModel[]) ?? [];
    const idByName = await this.regionService.resolveLegislativeCommitteeIds(
      result.chamber,
      rawCommittees,
    );
    const enrichedCommittees = rawCommittees.length
      ? rawCommittees.map((c) => ({
          ...c,
          legislativeCommitteeId:
            idByName.get(c.name?.trim() ?? '') ?? undefined,
        }))
      : undefined;

    return {
      ...result,
      party: result.party ?? undefined,
      photoUrl: result.photoUrl ?? undefined,
      contactInfo: (result.contactInfo as ContactInfoModel) ?? undefined,
      committees: enrichedCommittees,
      committeesSummary: result.committeesSummary ?? undefined,
      bio: result.bio ?? undefined,
      bioSource: result.bioSource ?? undefined,
      bioClaims: Array.isArray(result.bioClaims)
        ? (result.bioClaims as unknown as BioClaimModel[])
        : undefined,
      activitySummary: result.activitySummary ?? undefined,
      activitySummaryGeneratedAt:
        result.activitySummaryGeneratedAt ?? undefined,
      activitySummaryWindowDays: result.activitySummaryWindowDays ?? undefined,
      ...representativeProvenance(result),
      sourceUrl: result.sourceVersion?.sourceUrl ?? undefined,
    };
  }

  /**
   * Find representatives matching a user's civic districts.
   * Districts come from the user's geocoded address (Census API format).
   *
   * `@SkipAudit` (#1456): a signed-out visitor's page calls this with the
   * districts of the location they just looked up, and an audit row would
   * keep those districts beside their IP, the location record the public
   * lookup promises not to keep. `jurisdictionsByIds` and
   * `countySupervisorsAt` skip the audit for the same reason.
   */
  @Public()
  @SkipAudit()
  @Query(() => [RepresentativeModel])
  async representativesByDistricts(
    @Args({ name: 'congressionalDistrict', nullable: true })
    congressionalDistrict?: string,
    @Args({ name: 'stateSenatorialDistrict', nullable: true })
    stateSenatorialDistrict?: string,
    @Args({ name: 'stateAssemblyDistrict', nullable: true })
    stateAssemblyDistrict?: string,
    @Args({ name: 'countyRegionId', nullable: true })
    countyRegionId?: string,
  ): Promise<RepresentativeModel[]> {
    const [stateResults, countyResults] = await Promise.all([
      this.regionService.getRepresentativesByDistricts(
        congressionalDistrict,
        stateSenatorialDistrict,
        stateAssemblyDistrict,
      ),
      countyRegionId
        ? this.regionService.getRepresentativesByCounty(countyRegionId)
        : Promise.resolve([]),
    ]);

    return [...stateResults, ...countyResults].map((r) =>
      this.toRepresentativeModel(r),
    );
  }

  /**
   * All Board of Supervisors for a county region.
   * v1: returns all supervisors for the county — specific district
   * matching requires county shapefiles (follow-up to #22).
   */
  @Public()
  @Query(() => [RepresentativeModel])
  @Extensions({ complexity: 5 })
  async countyRepresentatives(
    @Args('countyRegionId') countyRegionId: string,
  ): Promise<RepresentativeModel[]> {
    const results =
      await this.regionService.getRepresentativesByCounty(countyRegionId);
    return results.map((r) => this.toRepresentativeModel(r));
  }

  // ==========================================
  // LEGISLATIVE ACTION QUERIES (issue #665)
  // ==========================================

  /**
   * At-a-glance activity counters for the rep detail page Layer 3.
   * Window defaults to 90 days; tune `sinceDays` for different
   * surfaces (e.g. session-long stats vs. last-month).
   */
  @Public()
  @Query(() => RepresentativeActivityStatsModel)
  async representativeActivityStats(
    @Args({ name: 'id', type: () => ID }) id: string,
    @Args({ name: 'sinceDays', type: () => Int, nullable: true })
    sinceDays?: number,
  ): Promise<RepresentativeActivityStatsModel> {
    return this.regionService.getRepresentativeActivityStats(
      id,
      sinceDays ?? 90,
    );
  }

  /**
   * Reverse-chronological feed of LegislativeActions for a rep.
   * `presence:yes` rows are filtered out by default — they're the
   * highest-volume / lowest-signal entries and are already
   * summarized in the attendance counter. Pass
   * `actionTypes: ["presence"]` (or set `includePresenceYes`) to
   * include them.
   */
  @Public()
  @Query(() => PaginatedLegislativeActions)
  async representativeActivity(
    @Args({ name: 'id', type: () => ID }) id: string,
    @Args({ name: 'actionTypes', type: () => [String], nullable: true })
    actionTypes?: string[],
    @Args({ name: 'includePresenceYes', nullable: true })
    includePresenceYes?: boolean,
    @Args({ name: 'skip', type: () => Int, nullable: true }) skip?: number,
    @Args({ name: 'take', type: () => Int, nullable: true }) take?: number,
  ): Promise<PaginatedLegislativeActions> {
    const result = await this.regionService.getRepresentativeActivity({
      representativeId: id,
      actionTypes,
      includePresenceYes,
      skip: skip ?? 0,
      take: take ?? 10,
    });
    return {
      items: result.items.map((r) => this.toLegislativeActionModel(r)),
      total: result.total,
      hasMore: result.hasMore,
    };
  }

  /**
   * Resolve a single LegislativeAction to its source passage —
   * verbatim text from `Minutes.rawText`. Returns null when the
   * action has no passage offsets recorded or the parent Minutes
   * has no rawText.
   */
  @Public()
  @Query(() => MinutesPassageModel, { nullable: true })
  async minutesPassage(
    @Args({ name: 'actionId', type: () => ID }) actionId: string,
  ): Promise<MinutesPassageModel | null> {
    return this.regionService.getMinutesPassage(actionId);
  }

  /**
   * At-a-glance activity counters for the legislative committee
   * detail page Layer 3. Window defaults to 90 days.
   */
  @Public()
  @Query(() => CommitteeActivityStatsModel)
  async committeeActivityStats(
    @Args({ name: 'committeeId', type: () => ID }) committeeId: string,
    @Args({ name: 'sinceDays', type: () => Int, nullable: true })
    sinceDays?: number,
  ): Promise<CommitteeActivityStatsModel> {
    return this.regionService.getCommitteeActivityStats(
      committeeId,
      sinceDays ?? 90,
    );
  }

  /**
   * Reverse-chronological feed of LegislativeActions linked to a
   * legislative committee — committee_hearing + committee_report +
   * amendment rows from minutes ingestion. Mirrors
   * `representativeActivity` but scoped by committeeId; no
   * presence-row filtering needed (presence rows aren't
   * committee-attributed).
   */
  @Public()
  @Query(() => PaginatedLegislativeActions)
  async committeeActivity(
    @Args({ name: 'committeeId', type: () => ID }) committeeId: string,
    @Args({ name: 'actionTypes', type: () => [String], nullable: true })
    actionTypes?: string[],
    @Args({ name: 'skip', type: () => Int, nullable: true }) skip?: number,
    @Args({ name: 'take', type: () => Int, nullable: true }) take?: number,
  ): Promise<PaginatedLegislativeActions> {
    const result = await this.regionService.getCommitteeActivity({
      committeeId,
      actionTypes,
      skip: skip ?? 0,
      take: take ?? 10,
    });
    return {
      items: result.items.map((r) => this.toLegislativeActionModel(r)),
      total: result.total,
      hasMore: result.hasMore,
    };
  }

  /**
   * Reverse-chronological feed of LegislativeActions linked to a Bill
   * via the canonical `billId` FK (issue #666). Powers the bill detail
   * page "History" tab — engrossments, enrollments, committee reports
   * and amendments extracted from Assembly weekly histories + daily
   * journals.
   */
  @Public()
  @Query(() => PaginatedLegislativeActions)
  async billActivity(
    @Args({ name: 'billId', type: () => ID }) billId: string,
    @Args({ name: 'actionTypes', type: () => [String], nullable: true })
    actionTypes?: string[],
    @Args({ name: 'skip', type: () => Int, nullable: true }) skip?: number,
    @Args({ name: 'take', type: () => Int, nullable: true }) take?: number,
  ): Promise<PaginatedLegislativeActions> {
    const result = await this.regionService.getBillActivity({
      billId,
      actionTypes,
      skip: skip ?? 0,
      take: take ?? 10,
    });
    return {
      items: result.items.map((r) => this.toLegislativeActionModel(r)),
      total: result.total,
      hasMore: result.hasMore,
    };
  }

  private toLegislativeActionModel(r: {
    id: string;
    externalId: string;
    body: string;
    date: Date;
    actionType: string;
    position: string | null;
    text: string | null;
    passageStart: number | null;
    passageEnd: number | null;
    rawSubject: string | null;
    representativeId: string | null;
    propositionId: string | null;
    billId: string | null;
    committeeId: string | null;
    minutesId: string;
    minutesExternalId: string;
  }): LegislativeActionModel {
    return {
      id: r.id,
      externalId: r.externalId,
      body: r.body,
      date: r.date,
      actionType: r.actionType,
      position: r.position ?? undefined,
      text: r.text ?? undefined,
      passageStart: r.passageStart ?? undefined,
      passageEnd: r.passageEnd ?? undefined,
      rawSubject: r.rawSubject ?? undefined,
      representativeId: r.representativeId ?? undefined,
      propositionId: r.propositionId ?? undefined,
      billId: r.billId ?? undefined,
      committeeId: r.committeeId ?? undefined,
      minutesId: r.minutesId,
      minutesExternalId: r.minutesExternalId,
    };
  }

  private toRepresentativeModel(r: RepresentativeRecord): RepresentativeModel {
    return {
      ...r,
      party: r.party ?? undefined,
      photoUrl: r.photoUrl ?? undefined,
      contactInfo: (r.contactInfo as ContactInfoModel) ?? undefined,
      committees: (r.committees as CommitteeAssignmentModel[]) ?? undefined,
      committeesSummary: r.committeesSummary ?? undefined,
      bio: r.bio ?? undefined,
      bioSource: r.bioSource ?? undefined,
      bioClaims: Array.isArray(r.bioClaims)
        ? (r.bioClaims as unknown as BioClaimModel[])
        : undefined,
    } as RepresentativeModel;
  }

  // ==========================================
  // LEGISLATIVE COMMITTEE QUERIES
  // ==========================================

  /**
   * Paginated list of legislative committees, optionally filtered by
   * chamber and/or a case-insensitive substring on `name`. The
   * `nameFilter` arg powers the as-you-type search box on the
   * committees list page (#672) — when non-empty, callers typically
   * also bump `take` past PAGE_SIZE so results aren't truncated by
   * the default page.
   */
  @Public()
  @Query(() => PaginatedLegislativeCommittees)
  @Extensions({ complexity: 15 })
  async legislativeCommittees(
    @Args() { skip, take }: PaginationArgs,
    @Args({ name: 'chamber', nullable: true }) chamber?: string,
    @Args({ name: 'nameFilter', nullable: true }) nameFilter?: string,
  ): Promise<PaginatedLegislativeCommittees> {
    const result = await this.regionService.listLegislativeCommittees({
      skip,
      take,
      chamber,
      nameFilter,
    });
    return {
      items: result.items.map((c) => ({
        id: c.id,
        externalId: c.externalId,
        name: c.name,
        chamber: c.chamber,
        url: c.url ?? undefined,
        description: c.description ?? undefined,
        memberCount: c.memberCount,
      })),
      total: result.total,
      hasMore: result.hasMore,
    };
  }

  /**
   * Detail view: committee + sorted members + best-effort recent hearings.
   */
  @Public()
  @Query(() => LegislativeCommitteeDetailModel, { nullable: true })
  async legislativeCommittee(
    @Args({ name: 'id', type: () => ID }) id: string,
  ): Promise<LegislativeCommitteeDetailModel | null> {
    const result = await this.regionService.getLegislativeCommittee(id);
    if (!result) return null;
    return {
      id: result.id,
      externalId: result.externalId,
      name: result.name,
      chamber: result.chamber,
      url: result.url ?? undefined,
      description: result.description ?? undefined,
      memberCount: result.memberCount,
      members: result.members.map((m) => ({
        representativeId: m.representativeId,
        name: m.name,
        role: m.role ?? undefined,
        party: m.party ?? undefined,
        photoUrl: m.photoUrl ?? undefined,
      })),
      hearings: result.hearings.map((h) => ({
        id: h.id,
        title: h.title,
        scheduledAt: h.scheduledAt,
        agendaUrl: h.agendaUrl ?? undefined,
      })),
      activitySummary: result.activitySummary ?? undefined,
      activitySummaryGeneratedAt:
        result.activitySummaryGeneratedAt ?? undefined,
      activitySummaryWindowDays: result.activitySummaryWindowDays ?? undefined,
      descriptionProvenance: result.descriptionProvenance,
      activitySummaryProvenance: result.activitySummaryProvenance,
      createdAt: result.createdAt,
      updatedAt: result.updatedAt,
    };
  }

  // ==========================================
  // CAMPAIGN FINANCE QUERIES
  // ==========================================

  /**
   * Get paginated committees
   */
  @Public()
  @Query(() => PaginatedCommittees)
  @Extensions({ complexity: 15 })
  async committees(
    @Args() { skip, take }: PaginationArgs,
    @Args({ name: 'sourceSystem', nullable: true }) sourceSystem?: string,
  ): Promise<PaginatedCommittees> {
    return this.regionService.getCommittees(skip, take, sourceSystem);
  }

  /**
   * Get a single committee by ID
   */
  @Public()
  @Query(() => CommitteeModel, { nullable: true })
  async committee(
    @Args({ name: 'id', type: () => ID }) id: string,
  ): Promise<CommitteeModel | null> {
    const result = await this.regionService.getCommittee(id);
    if (!result) return null;
    return {
      ...result,
      // Same gate as the list path (#1365) — a cover-page `candidate_name`
      // names someone unrelated on 17.7% of committees, and the detail page
      // must not be the one surface that still asserts it.
      ...committeeCandidateFields(result),
      propositionId: result.propositionId ?? undefined,
      party: result.party ?? undefined,
      sourceUrl: result.sourceUrl ?? undefined,
    };
  }

  /**
   * Get paginated contributions
   */
  @Public()
  @Query(() => PaginatedContributions)
  @Extensions({ complexity: 15 })
  async contributions(
    @Args() { skip, take }: PaginationArgs,
    @Args({ name: 'committeeId', nullable: true }) committeeId?: string,
    @Args({ name: 'sourceSystem', nullable: true }) sourceSystem?: string,
  ): Promise<PaginatedContributions> {
    return this.regionService.getContributions(
      skip,
      take,
      committeeId,
      sourceSystem,
    );
  }

  /**
   * Get a single contribution by ID
   */
  @Public()
  @Query(() => ContributionModel, { nullable: true })
  async contribution(
    @Args({ name: 'id', type: () => ID }) id: string,
  ): Promise<ContributionModel | null> {
    const result = await this.regionService.getContribution(id);
    if (!result) return null;
    // Same allowlist the list query uses — donor employer/occupation/ZIP never
    // leave the service (#980).
    return toPublicContribution(result);
  }

  /**
   * Get paginated expenditures
   */
  @Public()
  @Query(() => PaginatedExpenditures)
  @Extensions({ complexity: 15 })
  async expenditures(
    @Args() { skip, take }: PaginationArgs,
    @Args({ name: 'committeeId', nullable: true }) committeeId?: string,
    @Args({ name: 'sourceSystem', nullable: true }) sourceSystem?: string,
  ): Promise<PaginatedExpenditures> {
    return this.regionService.getExpenditures(
      skip,
      take,
      committeeId,
      sourceSystem,
    );
  }

  /**
   * Get a single expenditure by ID
   */
  @Public()
  @Query(() => ExpenditureModel, { nullable: true })
  async expenditure(
    @Args({ name: 'id', type: () => ID }) id: string,
  ): Promise<ExpenditureModel | null> {
    const result = await this.regionService.getExpenditure(id);
    if (!result) return null;
    return {
      ...result,
      // Non-null: getExpenditure filters committeeId != null (#980).
      committeeId: result.committeeId as string,
      amount: Number(result.amount),
      purposeDescription: result.purposeDescription ?? undefined,
      expenditureCode: result.expenditureCode ?? undefined,
      candidateName: result.candidateName ?? undefined,
      propositionTitle: result.propositionTitle ?? undefined,
      supportOrOppose: result.supportOrOppose ?? undefined,
      // Nullable since #991 — absent means the filer reported none.
      payeeName: result.payeeName ?? undefined,
      date: result.date ?? undefined,
    };
  }

  /**
   * Get paginated independent expenditures
   */
  @Public()
  @Query(() => PaginatedIndependentExpenditures)
  @Extensions({ complexity: 15 })
  async independentExpenditures(
    @Args() { skip, take }: PaginationArgs,
    @Args({ name: 'committeeId', nullable: true }) committeeId?: string,
    @Args({ name: 'supportOrOppose', nullable: true })
    supportOrOppose?: string,
    @Args({ name: 'sourceSystem', nullable: true }) sourceSystem?: string,
  ): Promise<PaginatedIndependentExpenditures> {
    return this.regionService.getIndependentExpenditures(
      skip,
      take,
      committeeId,
      supportOrOppose,
      sourceSystem,
    );
  }

  /**
   * Get a single independent expenditure by ID
   */
  @Public()
  @Query(() => IndependentExpenditureModel, { nullable: true })
  async independentExpenditure(
    @Args({ name: 'id', type: () => ID }) id: string,
  ): Promise<IndependentExpenditureModel | null> {
    const result = await this.regionService.getIndependentExpenditure(id);
    if (!result) return null;
    return {
      ...result,
      // Non-null: getIndependentExpenditure filters committeeId != null (#955).
      committeeId: result.committeeId as string,
      amount: Number(result.amount),
      candidateName: result.candidateName ?? undefined,
      propositionTitle: result.propositionTitle ?? undefined,
      electionDate: result.electionDate ?? undefined,
      description: result.description ?? undefined,
    };
  }

  // ==========================================
  // BILL QUERIES (issue #686)
  // ==========================================

  /**
   * Paginated list of bills, optionally filtered by measureTypeCode,
   * sessionYear, authorId, committeeId, or coAuthorId. Orders by
   * lastActionDate desc. Combining authorId with coAuthorId is AND-semantic
   * (rare; useful for "all bills this rep touched in any role"). See #594.
   *
   * `lifecycle` (#747) defaults to ACTIVE — currently moveable bills only.
   * INACTIVE returns chaptered + dead together; ALL skips the filter for
   * admin/research callers.
   */
  @Public()
  @Query(() => PaginatedBillsModel)
  @Extensions({ complexity: 15 })
  async bills(
    @Args() { skip, take }: PaginationArgs,
    @Args({ name: 'measureTypeCode', nullable: true }) measureTypeCode?: string,
    @Args({ name: 'sessionYear', nullable: true }) sessionYear?: string,
    @Args({ name: 'authorId', type: () => ID, nullable: true })
    authorId?: string,
    @Args({ name: 'committeeId', type: () => ID, nullable: true })
    committeeId?: string,
    @Args({ name: 'coAuthorId', type: () => ID, nullable: true })
    coAuthorId?: string,
    @Args({
      name: 'lifecycle',
      type: () => BillLifecycle,
      nullable: true,
      defaultValue: BillLifecycle.ACTIVE,
    })
    lifecycle: BillLifecycle = BillLifecycle.ACTIVE,
    @Args() { search }: OptionalSearchArgs = {},
  ): Promise<PaginatedBillsModel> {
    return this.regionService.getBills(
      skip,
      take,
      measureTypeCode,
      sessionYear,
      authorId,
      committeeId,
      coAuthorId,
      lifecycle,
      search,
    );
  }

  /**
   * Single bill by ID, including all votes and co-authors.
   */
  @Public()
  @Query(() => BillModel, { nullable: true })
  async bill(
    @Args({ name: 'id', type: () => ID }) id: string,
  ): Promise<BillModel | null> {
    return this.regionService.getBill(id);
  }

  /**
   * Trigger a data sync (admin only).
   * Optionally filter by data types — when omitted, syncs all.
   * Optionally cap AI enrichment (bios, committee summaries) at
   * `maxReps` per run — useful during testing to verify pipeline
   * plumbing without a full-roster LLM cycle. When omitted, falls
   * back to the generator env-var caps (or unlimited).
   */
  // ==========================================
  // JURISDICTION RESOLUTION (#690)
  // ==========================================

  /**
   * Return all civic jurisdictions resolved for the authenticated user's
   * primary address, grouped by level (legislative → county → municipal → district).
   */
  @Query(() => [UserJurisdictionModel])
  @UseGuards(AuthGuard)
  @Extensions({ complexity: 10 })
  async myJurisdictions(
    @Context() context: GqlContext,
  ): Promise<UserJurisdictionModel[]> {
    const user = getUserFromContext(context);
    const rows = await this.regionService.getJurisdictionsForUser(user.id);

    return rows.map((row) => ({
      resolvedBy: row.resolvedBy,
      resolvedAt: row.resolvedAt,
      jurisdiction: {
        ...row.jurisdiction,
        fipsCode: row.jurisdiction.fipsCode ?? undefined,
        ocdId: row.jurisdiction.ocdId ?? undefined,
        parent: row.jurisdiction.parent
          ? {
              ...row.jurisdiction.parent,
              fipsCode: row.jurisdiction.parent.fipsCode ?? undefined,
              ocdId: row.jurisdiction.parent.ocdId ?? undefined,
            }
          : undefined,
      } as JurisdictionModel,
    }));
  }

  /**
   * Board of Supervisors for the authenticated user's county, resolved
   * from their primary address via FIPS code → county region plugin.
   * Returns [] when no county jurisdiction is resolved or county plugin
   * is not yet enabled (#22).
   */
  @Query(() => [RepresentativeModel])
  @UseGuards(AuthGuard)
  @Extensions({ complexity: 10 })
  async myCountySupervisors(
    @Context() context: GqlContext,
  ): Promise<RepresentativeModel[]> {
    const user = getUserFromContext(context);
    const results = await this.regionService.getMyCountySupervisors(user.id);
    return results.map((r) => this.toRepresentativeModel(r));
  }

  /**
   * `myCountySupervisors` for a visitor without an account (#1456), from
   * the jurisdiction ids their device kept.
   *
   * `@SkipAudit` for the reason `jurisdictionsByIds` has it: the ids are the
   * visitor's location at district resolution, and an audit row would keep
   * them next to the visitor's IP.
   */
  @Public()
  @SkipAudit()
  @Query(() => [RepresentativeModel], {
    description:
      'The Board of Supervisors for the county among these districts, narrowed to one seat when the supervisorial district is among them.',
  })
  @Extensions({ complexity: 10 })
  async countySupervisorsAt(
    @Args() { ids }: JurisdictionsByIdsArgs,
  ): Promise<RepresentativeModel[]> {
    const results = await this.regionService.getCountySupervisorsAt(ids);
    return results.map((r) => this.toRepresentativeModel(r));
  }

  /**
   * Any county's board (#1481), for a reader browsing without a location.
   * A county code chosen from a list isn't personal, so this is an ordinary
   * public read, audited like any other.
   */
  @Public()
  @Query(() => CountyBoardModel, {
    description:
      "A county's governing board: its members, its seat count, and whether its district lines are loaded.",
  })
  @Extensions({ complexity: 10 })
  async countyBoard(
    @Args() { fips }: CountyFipsArgs,
  ): Promise<CountyBoardModel> {
    const board = await this.regionService.getCountyBoard(fips);
    return {
      ...board,
      members: board.members.map((r) => this.toRepresentativeModel(r)),
    };
  }

  /**
   * A county's next meetings, soonest first (#1482). Empty when no region
   * covers the county.
   */
  @Public()
  @Query(() => [MeetingModel], {
    description:
      "A county's next meetings, soonest first. Empty when the county's meetings aren't in the record.",
  })
  @Extensions({ complexity: 10 })
  async upcomingMeetings(
    @Args() { fips, take }: UpcomingMeetingsArgs,
  ): Promise<MeetingModel[]> {
    const meetings = await this.regionService.getUpcomingMeetings(fips, take);
    return meetings.map((row) => toMeetingModel(row));
  }

  /**
   * The local governments that share a county (#1484): its cities and
   * school districts. Any county, for anyone; a county code chosen from a
   * list isn't personal, so this is an ordinary public read.
   */
  @Public()
  @Query(() => CountyGovernmentsModel, {
    description:
      'The local governments that share a county: its cities and school districts. Special districts are not included. `loaded` is false when the county is not in the record.',
  })
  @Extensions({ complexity: 10 })
  async countyGovernments(
    @Args() { fips }: CountyFipsArgs,
  ): Promise<CountyGovernmentsModel> {
    return this.countyGovernmentsQuery.forCounty(fips);
  }

  /**
   * The legislature of the state a county is in (#1553): how many districts
   * each chamber's map draws, and where it comes from. Any county, for
   * anyone; an ordinary public read.
   */
  @Public()
  @Query(() => StateLegislatureModel, {
    description:
      "The legislature of the state a county is in: each chamber's count of districts, with their boundary source.",
  })
  @Extensions({ complexity: 10 })
  async stateLegislature(
    @Args() { fips }: CountyFipsArgs,
  ): Promise<StateLegislatureModel> {
    return this.stateLegislatureQuery.forCounty(fips);
  }

  /**
   * A county's figures (#1485): each metric's latest vintage, with its
   * source and the state's value. Empty for a county with none loaded. A
   * county code chosen from a list isn't personal: an ordinary public read.
   */
  @Public()
  @Query(() => [CountyStatisticModel], {
    description:
      "A county's figures: each one's latest vintage, its source, and the state's value of the same figure. Empty when none is loaded.",
  })
  @Extensions({ complexity: 10 })
  async countyStatistics(
    @Args() { fips }: CountyFipsArgs,
  ): Promise<CountyStatisticModel[]> {
    return this.countyStatisticsQuery.forCounty(fips);
  }

  /**
   * Where an enabled county's data comes from, when we last checked and
   * read it, and what we can't read and why (#1600). Public: the region's
   * published config and the dates we read it. Null for a county that
   * isn't enabled on this node.
   */
  @Public()
  @Query(() => RegionDataSourcesModel, {
    nullable: true,
    description:
      "Where an enabled county's data comes from, when it was last checked and read, and what can't be read and why. Null when the county isn't enabled.",
  })
  @Extensions({ complexity: 10 })
  async countyDataSources(
    @Args() { fips }: CountyFipsArgs,
  ): Promise<RegionDataSourcesModel | null> {
    return this.dataSourcesQuery.forCounty(fips);
  }

  /**
   * The state's sources and every enabled county's (#1600), for the
   * statewide index of data sources.
   */
  @Public()
  @Query(() => [RegionDataSourcesModel], {
    description:
      "The state's data sources and every enabled county's, the state first.",
  })
  @Extensions({ complexity: 30 })
  async dataSourcesIndex(): Promise<RegionDataSourcesModel[]> {
    return this.dataSourcesQuery.index();
  }

  /**
   * One figure for every county (#1576), at one vintage, for the statewide
   * map. Public aggregates: the same figures each county's page shows.
   */
  @Public()
  @Query(() => CountyStatisticLayerModel, {
    nullable: true,
    description:
      'One figure for every county that has it, at the latest vintage any county has, with its source. Null when no county has it.',
  })
  @Extensions({ complexity: 20 })
  async countyStatisticLayer(
    @Args() { metric }: CountyStatisticMetricArgs,
  ): Promise<CountyStatisticLayerModel | null> {
    return this.countyStatisticsQuery.layer(metric);
  }

  /**
   * The next election a county's voters face (#1497), with its deadlines and
   * the county's measures on that ballot. Null when the calendar holds none.
   * A county code chosen from a list isn't personal: an ordinary public read.
   */
  @Public()
  @Query(() => NextElectionModel, {
    nullable: true,
    description:
      "The next election a county's voters face, with its deadlines and the county's measures on that ballot. Null when the election calendar holds none.",
  })
  @Extensions({ complexity: 20 })
  async nextElection(
    @Args() { fips }: CountyFipsArgs,
  ): Promise<NextElectionModel | null> {
    return this.regionService.getNextElection(fips);
  }

  /**
   * A county's measures on its recent ballots (#1483), for any county. A
   * county code chosen from a list isn't personal, so this is an ordinary
   * public read. Priced by how many ballots it may return.
   */
  @Public()
  @Query(() => CountyMeasuresModel, {
    description:
      "A county's measures on its recent ballots, most recent first. `loaded` is false when the county's measures aren't in the record.",
  })
  @Extensions({
    complexity: (opts: {
      args: { elections?: number };
      childComplexity: number;
    }) => (opts.args.elections ?? 2) * (opts.childComplexity + 5),
  })
  async countyMeasures(
    @Args() { fips, elections }: CountyMeasuresArgs,
  ): Promise<CountyMeasuresModel> {
    return this.regionService.getCountyMeasures(fips, elections);
  }

  /**
   * How many meetings a county has held since a date (#1482, #1490), with
   * its record's source. Null when the county's meetings aren't in the
   * record, or the record doesn't reach back that far: neither is zero.
   */
  @Public()
  @Query(() => MeetingsCountModel, {
    nullable: true,
    description:
      "How many meetings a county has held since a date, with its record's source. Null when the county's meetings aren't in the record, or the record doesn't reach back to `since`.",
  })
  async meetingsCount(
    @Args() { fips, since }: MeetingsCountArgs,
  ): Promise<MeetingsCountModel | null> {
    return this.regionService.getMeetingsCount(fips, since);
  }

  @Mutation(() => Int)
  @UseGuards(AuthGuard)
  @Roles(Role.Admin)
  async invalidateManifest(
    @Args('regionId') regionId: string,
    @Args('sourceUrl') sourceUrl: string,
  ): Promise<number> {
    return this.regionService.invalidateManifest(regionId, sourceUrl);
  }

  @Mutation(() => RegionPluginModel)
  @UseGuards(AuthGuard)
  @Roles(Role.Admin)
  async updateRegionPlugin(
    @Args('name') name: string,
    @Args('enabled') enabled: boolean,
    // Cascade-down: also toggle every descendant plugin (e.g. enable a whole
    // state's counties in one call). Defaults false → unchanged single-row
    // behavior. `cascadedCount` on the result reports how many were touched.
    // See #886.
    @Args('cascade', { defaultValue: false }) cascade: boolean,
    @Context() ctx?: { req: { user?: { id?: string } } },
  ): Promise<RegionPluginModel> {
    const plugin = await this.regionService.setRegionPluginEnabled(
      name,
      enabled,
      cascade,
    );
    // A county enabled or disabled appears on, or leaves, the sources pages.
    await this.dataSourcesQuery.invalidate();
    if (enabled) await this.loadBoundariesAfterEnable(name, ctx);
    return plugin;
  }

  /**
   * An enabled county's districts should be on the map without a forced
   * refresh (#1607). The unforced boundary job fetches only layers with
   * nothing loaded, so this costs one layer per newly enabled county, and
   * nothing when every map is already in. A failure to enqueue is logged,
   * not thrown: the plugin is enabled, and the daily boundaries job loads
   * the county anyway.
   */
  private async loadBoundariesAfterEnable(
    name: string,
    ctx?: { req: { user?: { id?: string } } },
  ): Promise<void> {
    try {
      await this.enqueueBoundaryJob(false, ctx?.req?.user?.id);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `Enabled ${name}, but could not enqueue its boundary load (${message}); the daily boundaries job will load it.`,
      );
    }
  }

  /**
   * Force a re-read of `region_plugins` and hot-swap the active local
   * plugin in memory. Recovery mutation for cases where the DB changed
   * out of band — e.g. integration tests, manual SQL — and the in-memory
   * active region drifted from the table. The normal `updateRegionPlugin`
   * mutation now triggers this automatically; only call this directly
   * when the table changed without going through the mutation. See #796.
   */
  @Mutation(() => Boolean)
  @UseGuards(AuthGuard)
  @Roles(Role.Admin)
  async refreshActiveRegion(): Promise<boolean> {
    // Forced: the plugin rows may compare equal while the in-memory state
    // they built has drifted, which is what this recovery is for (S2).
    await this.regionService.refreshActiveLocalPlugin(true);
    return true;
  }

  /**
   * Enqueue a boundary refresh for the active region and return the job
   * immediately. Idempotent by default (the worker skips when jurisdictions
   * are already populated); pass `force: true` to re-fetch from source —
   * useful after redistricting or when TIGER publishes a new vintage.
   *
   * Runs on the `region-sync` queue rather than in the request, so the
   * ~5-minute, ~6.3k-geometry load survives Cloudflare\'s ~100s proxy
   * timeout and any region-container restart, and the final counts are
   * retrievable by polling `regionSyncJob(jobId)` instead of being lost to
   * a 524. County-published boundaries (#1136) are appended last in the
   * batch, so a request-path load truncated them every time — see
   * opuspopuli#1122. Admin-only; the boot-time load still runs unauthed,
   * from BoundaryBootService in the region service (opuspopuli#804, #1475).
   */
  @Mutation(() => RegionSyncJobModel)
  @UseGuards(AuthGuard)
  @Roles(Role.Admin)
  async refreshBoundaries(
    @Args('force', { type: () => Boolean, nullable: true })
    force?: boolean,
    @Context() ctx?: { req: { user?: { id?: string } } },
  ): Promise<RegionSyncJobModel> {
    return this.enqueueBoundaryJob(force ?? false, ctx?.req?.user?.id);
  }

  @Mutation(() => RegionSyncJobModel)
  @UseGuards(AuthGuard)
  @Roles(Role.Admin)
  async syncRegionData(
    @Args('dataTypes', { type: () => [DataTypeGQL], nullable: true })
    dataTypes?: DataTypeGQL[],
    @Args('depth', { type: () => SyncDepthGQL, nullable: true })
    depth?: SyncDepthGQL,
    @Args('regionId', { nullable: true })
    regionId?: string,
    @Args('maxReps', { type: () => Int, nullable: true })
    maxReps?: number,
    @Args('maxBills', { type: () => Int, nullable: true })
    maxBills?: number,
    @Args('maxDocuments', { type: () => Int, nullable: true })
    maxDocuments?: number,
    @Args('resetWatermark', { type: () => Boolean, nullable: true })
    resetWatermark?: boolean,
    @Context() ctx?: { req: { user?: { id?: string } } },
  ): Promise<RegionSyncJobModel> {
    const userId = ctx?.req?.user?.id;
    return this.enqueueSyncJob(
      {
        regionId,
        dataTypes: dataTypes as string[],
        depth: depth as string,
        maxReps,
        maxBills,
        maxDocuments,
        resetWatermark,
      },
      userId,
    );
  }

  /**
   * Stop a region sync (admin only).
   *
   * Two mechanisms, because a job can be in two very different states:
   *
   * - **Still waiting** — removed from the queue outright, so it never starts.
   * - **Already running** — the row is marked `cancelled` and the worker stops
   *   at its next job boundary. The in-flight LLM call is NOT interrupted;
   *   killing that needs cooperative cancellation threaded through every sync
   *   service, which is filed separately.
   *
   * The row flag is the load-bearing half. BullMQ re-delivers a stalled job
   * when a worker restarts, so without a durable "do not run this" marker a
   * bad job begins again from item 1 on every boot — on 2026-09-22 that left
   * hand-edited Redis as the only way to stop a run that was failing every
   * item for ten hours.
   *
   * Returns true when this call cancelled the job — NOT that work has already
   * stopped. A running job keeps going until its current item finishes, which
   * for an LLM-backed sync can be minutes. The `regionSyncJob` query is how an
   * operator confirms it actually stopped; this only confirms it was asked to.
   *
   * @returns True if this call cancelled it; false if it had already finished
   */
  @Mutation(() => Boolean)
  @UseGuards(AuthGuard)
  @Roles(Role.Admin)
  @Extensions({ complexity: 10 })
  async cancelRegionSync(
    @Args('jobId', { type: () => ID }) jobId: string,
    @Args('reason', { nullable: true }) reason?: string,
  ): Promise<boolean> {
    const why = reason?.trim() || 'cancelled by an administrator';
    const cancelled = await this.pipelineJobService.cancel(jobId, why);
    // A fanned-out request (S2) cancels its children with it — even when the
    // request itself had already closed: a fan-out that failed part-way
    // closes it FAILED while the children it did enqueue still run, and they
    // are not listed anywhere an admin could find them to cancel one by one.
    const children = await this.pipelineJobService.cancelChildren(jobId, why);
    if (!cancelled && children.length === 0) return false;
    // A child's own cancel may be the one that closes its parent.
    const link = await this.pipelineJobService.findQueueLink(jobId);
    if (link?.parentJobId) {
      await this.pipelineJobService.settleParent(link.parentJobId);
    }

    // Best-effort: drops each if it has not started. A running job is left
    // to the boundary check — see removeJobIfPending, which deliberately
    // refuses to remove an ACTIVE job rather than orphan a worker holding its
    // lock. By the row's queue id, which is not always its row id (a child's
    // is `<parent>-<type>`, a startup job's `startup-<date>`).
    const own = cancelled ? [link?.bullmqJobId ?? jobId] : [];
    for (const queued of [...own, ...children]) {
      await this.queueService.removeJobIfPending(REGION_SYNC_QUEUE, queued);
    }
    return true;
  }

  @Query(() => RegionSyncJobModel, { nullable: true })
  @UseGuards(AuthGuard)
  @Roles(Role.Admin)
  async regionSyncJob(
    @Args('jobId', { type: () => ID }) jobId: string,
  ): Promise<RegionSyncJobModel | null> {
    return this.pipelineJobService.findById(jobId);
  }

  @Query(() => [RegionSyncJobModel])
  @UseGuards(AuthGuard)
  @Roles(Role.Admin)
  async recentRegionSyncJobs(
    @Args('limit', { type: () => Int, nullable: true, defaultValue: 20 })
    limit: number,
  ): Promise<RegionSyncJobModel[]> {
    return this.pipelineJobService.findRecent(Math.min(limit, 100));
  }

  @Query(() => [ScheduledSyncJobModel])
  @UseGuards(AuthGuard)
  @Roles(Role.Admin)
  async scheduledSyncJobs(): Promise<ScheduledSyncJobModel[]> {
    return this.queueService.listSchedulers(REGION_SYNC_QUEUE);
  }

  private async enqueueSyncJob(
    args: {
      regionId?: string;
      dataTypes?: string[];
      depth?: string;
      maxReps?: number;
      maxBills?: number;
      maxDocuments?: number;
      resetWatermark?: boolean;
    },
    userId?: string,
  ): Promise<RegionSyncJobModel> {
    // A civic sync persists every arg to the row and carries the same set on
    // the queue payload — no boundary-only extras.
    return this.createAndEnqueueJob(args, args, userId);
  }

  /**
   * Shared create-row + enqueue for every region-sync job (#1122). `rowFields`
   * are persisted on the `pipeline_jobs` row; `payloadFields` ride the BullMQ
   * job (a superset — e.g. the boundary `force` flag, which has no column).
   * The row id is pre-generated so `bullmq_job_id` matches it from creation,
   * which lets the worker own the RUNNING transition without a second call.
   */
  private async createAndEnqueueJob(
    rowFields: {
      regionId?: string;
      dataTypes?: string[];
      depth?: string;
      maxReps?: number;
      maxBills?: number;
      maxDocuments?: number;
      resetWatermark?: boolean;
    },
    payloadFields: Partial<RegionSyncJobData>,
    userId?: string,
  ): Promise<RegionSyncJobModel> {
    const jobId = randomUUID();

    const row = await this.pipelineJobService.create({
      id: jobId,
      bullmqJobId: jobId,
      triggerSource: TRIGGER_SOURCE.MANUAL,
      enqueuedBy: userId,
      ...rowFields,
    });

    const jobData: RegionSyncJobData = {
      pipelineJobId: row.id,
      triggerSource: TRIGGER_SOURCE.MANUAL,
      ...payloadFields,
    };

    await this.queueService.enqueue(REGION_SYNC_QUEUE, jobData, {
      jobId: row.id,
    });

    const job = await this.pipelineJobService.findById(row.id);
    return job!;
  }

  /**
   * Enqueue a boundary-refresh job on the `region-sync` queue (#1122).
   * Carries `dataTypes: ["boundaries"]` so the region-worker dispatches it
   * to `BoundaryLoaderService.loadAll({ force })` instead of the civic
   * `syncAll` path.
   */
  private async enqueueBoundaryJob(
    force: boolean,
    userId?: string,
  ): Promise<RegionSyncJobModel> {
    // dataTypes marks it a boundary job for the worker to dispatch; `force`
    // rides the payload only (no column) and defaults false at the loader.
    return this.createAndEnqueueJob(
      { dataTypes: [DataTypeGQL.BOUNDARIES] },
      { dataTypes: [DataTypeGQL.BOUNDARIES], force },
      userId,
    );
  }
}
