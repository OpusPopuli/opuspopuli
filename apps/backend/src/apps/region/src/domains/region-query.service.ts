import { Injectable, Logger, Optional } from '@nestjs/common';
import { inEffectWhere } from 'src/common/geocoding/in-effect';
import { governmentNamesOf } from './government-names';
import type { GovernmentNamesModel } from './models/government-names.model';
import { DbService, Prisma } from '@opuspopuli/relationaldb-provider';
import { DataType } from '@opuspopuli/region-provider';

import { RegionCacheService } from './region-cache.service';
import { committeeCandidateFields } from './committee-candidate-display';
import { spentScheduleFilter } from './expenditure-schedules';
import {
  PropositionFundingService,
  type PropositionFunding,
} from './proposition-funding.service';
import {
  RepresentativeFundingService,
  type RepresentativeFunding,
} from './representative-funding.service';
import { LegislativeCommitteeLinkerService } from './legislative-committee-linker.service';
import {
  LegislativeCommitteeService,
  type LegislativeCommitteeListItem,
  type LegislativeCommitteeDetail,
  type PaginatedLegislativeCommittees as PaginatedLegislativeCommitteesShape,
} from './legislative-committee.service';
import { CivicsBlockModel } from './models/region-info.model';
import {
  mergeLifecycleStages,
  mergeMeasureTypes,
  remapStageIds,
} from './civics-identity';
import {
  PaginatedPropositions,
  PropositionModel,
  PropositionStatusGQL,
} from './models/proposition.model';
import {
  MAX_SEARCH_WINDOW,
  RegionSearchService,
  SNIPPET_START,
  type BillSearchFilters,
  type PropositionSearchFilters,
  type UnifiedSearchKind,
  type UnifiedSearchRow,
} from './region-search.service';
import {
  PaginatedRegionSearchModel,
  RegionSearchItemModel,
  SearchResultType,
  type RegionSearchResult,
} from './models/region-search.model';
import type { LegislativeCommitteeModel } from './models/legislative-committee.model';

import { PaginatedMeetings } from './models/meeting.model';
import {
  ClaimSeverityGQL,
  MinutesClaimKindGQL,
  MinutesModel,
  PaginatedMinutes,
} from './models/minutes.model';
import type { MinutesSummaryClaim } from '@opuspopuli/common';
import {
  BioClaimModel,
  CommitteeAssignmentModel,
  ContactInfoModel,
  PaginatedRepresentatives,
} from './models/representative.model';
import { PaginatedCommittees } from './models/committee.model';
import { PaginatedContributions } from './models/contribution.model';
import { PaginatedExpenditures } from './models/expenditure.model';
import { PaginatedIndependentExpenditures } from './models/independent-expenditure.model';
import {
  BillModel,
  BillVoteModel,
  BillCoAuthorModel,
  BillAiSummaryModel,
  PaginatedBillsModel,
  BillLifecycle,
} from './models/bill.model';

import {
  buildAiProvenance,
  civicsSourceProvenance,
  SOURCE_VERSION_REF_SELECT,
  type SourceRef,
} from './ai-provenance';

/**
 * What a bill's summary was written from (`region-sync.service.ts`
 * `billTextFor`). Text from the legislature's bulk export is recorded by
 * version (`aiSummarySourceVersion`) — never a page — so the receipt names
 * that version and no URL. Keyed on the recorded version, not on today's
 * `statusSource`, which can change after the summary was written. A
 * page-sourced bill's text is fetched from `fullTextUrl`; an official bill
 * with no recorded version names nothing rather than guess.
 */
function billSummarySource(b: {
  statusSource: string | null;
  aiSummarySourceVersion: string | null;
  fullTextUrl: string | null;
}): SourceRef {
  if (b.aiSummarySourceVersion) {
    return { sourceRef: b.aiSummarySourceVersion };
  }
  if (b.statusSource === 'official') return {};
  return { sourceUrl: b.fullTextUrl };
}
import {
  mapPropositionRecord,
  type PropositionRecord,
  type RepresentativeRecord,
} from './region.service';

/**
 * Map the BillLifecycle GraphQL enum to the Prisma where-clause fragment
 * that filters the `bills` table by lifecycle phase (#747). Returning an
 * object literal lets callers spread the result into a wider where clause.
 */
function lifecycleClause(
  lifecycle: BillLifecycle,
): { isActive?: boolean } | Record<string, never> {
  if (lifecycle === BillLifecycle.ACTIVE) return { isActive: true };
  if (lifecycle === BillLifecycle.INACTIVE) return { isActive: false };
  return {};
}

/** Prisma range clause covering one calendar year of electionDate (#1153). */
function electionYearRange(year: number): { gte: Date; lt: Date } {
  return {
    gte: new Date(Date.UTC(year, 0, 1)),
    lt: new Date(Date.UTC(year + 1, 0, 1)),
  };
}

/** How many meetings a county has held since a date, and its source (#1490). */
export interface MeetingsCountRecord {
  fips: string;
  since: Date;
  count: number;
  sourceUrl: string | null;
  retrievedAt: Date;
}

/**
 * Where a region's meeting record is read from: the URL of its one meetings
 * source, as its origin and path only. Null with none, or with several,
 * since no one link is then the whole record's source.
 *
 * The URL comes from server-side config and goes to anyone: a query string
 * or user info could carry a credential (an API `?token=`), so neither is
 * published.
 */
export function meetingsSourceOf(config: unknown): string | null {
  const urls = meetingsSources(config)
    .map((source) => source.url)
    .filter((url): url is string => typeof url === 'string');
  return urls.length === 1 ? publicLink(urls[0]) : null;
}

/**
 * The language a region's agendas are written in (#1495), from its meetings
 * source's `publicComment`, so a page in another language can mark the
 * passage with it. Null when no source names one, or sources disagree.
 */
export function publicCommentLanguageOf(config: unknown): string | null {
  const languages = new Set(
    meetingsSources(config)
      .map((source) => source.publicComment?.language)
      .filter((language): language is string => typeof language === 'string'),
  );
  return languages.size === 1 ? [...languages][0] : null;
}

/** A region config's meetings sources, as far as their shape is known. */
function meetingsSources(
  config: unknown,
): { url?: unknown; publicComment?: { language?: unknown } }[] {
  const sources = (config as { dataSources?: unknown } | null)?.dataSources;
  if (!Array.isArray(sources)) return [];
  return sources.filter(
    (source) =>
      typeof source === 'object' &&
      source !== null &&
      (source as { dataType?: unknown }).dataType === 'meetings',
  );
}

/** A URL's origin and path, without query, fragment or user info; or null. */
export function publicLink(url: string): string | null {
  try {
    const { origin, pathname } = new URL(url);
    return origin === 'null' ? null : `${origin}${pathname}`;
  } catch {
    return null;
  }
}

/** One of a county's ballots and its measures (#1483). */
export interface CountyBallotRecord {
  electionDate: Date;
  measures: PropositionModel[];
}

/** A county's measures, or that its measures aren't in the record (#1483). */
export interface CountyMeasuresRecord {
  fips: string;
  loaded: boolean;
  elections: CountyBallotRecord[];
}

/**
 * Ballot order for one election's measures: shorter designations first,
 * then alphabetical, so A…Z come before AA and Measure 9 before Measure 10.
 * Ids within one region and election share their prefix, so the order is
 * the designation's, whatever form a region gives its ids.
 */
export function ballotOrder(a: string, b: string): number {
  return a.length - b.length || a.localeCompare(b, 'en');
}

/** The next election a county faces (#1497); days as `YYYY-MM-DD`. */
export interface NextElectionRecord {
  fips: string;
  date: string;
  kind: string;
  name: string;
  countySpecial: boolean;
  registrationDeadline: string | null;
  vbmRequestDeadline: string | null;
  sourceUrl: string;
  retrievedAt: Date;
  measuresLoaded: boolean;
  measures: PropositionModel[];
}

/** Where a day ends last: an election day hasn't passed until it has here. */
const LATEST_TIME_ZONE = 'Etc/GMT+12';

/** Whether the runtime knows this IANA time zone. */
function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** The calendar day an instant falls on in a time zone, as `YYYY-MM-DD`. */
export function calendarDay(instant: Date, timeZone: string): string {
  // en-CA formats a date as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);
}

/** The UTC calendar day of a date, as `YYYY-MM-DD`. */
function electionDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** The half-open UTC range covering one `YYYY-MM-DD` day. */
function dayRange(day: string): { gte: Date; lt: Date } {
  const start = new Date(`${day}T00:00:00.000Z`);
  return { gte: start, lt: new Date(start.getTime() + 86_400_000) };
}

/** The `count` most recent distinct election days among these dates. */
export function recentElectionDays(
  dates: readonly Date[],
  count: number,
): string[] {
  return [...new Set(dates.map(electionDay))]
    .sort((a, b) => b.localeCompare(a))
    .slice(0, count);
}

/**
 * Measures grouped by election day, newest first, each in ballot order. A
 * ballot's date is its day's midnight UTC.
 */
export function groupIntoBallots(
  measures: readonly PropositionModel[],
): CountyBallotRecord[] {
  const byDay = new Map<string, PropositionModel[]>();
  for (const measure of measures) {
    if (!measure.electionDate) continue;
    const day = electionDay(measure.electionDate);
    byDay.set(day, [...(byDay.get(day) ?? []), measure]);
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([day, group]) => ({
      electionDate: new Date(`${day}T00:00:00.000Z`),
      measures: group.sort((x, y) => ballotOrder(x.externalId, y.externalId)),
    }));
}

// ─── Local type aliases ───────────────────────────────────────────────────────

type MeetingRecord = {
  id: string;
  externalId: string;
  title: string;
  body: string;
  scheduledAt: Date;
  location: string | null;
  agendaUrl: string | null;
  videoUrl: string | null;
  createdAt: Date;
  updatedAt: Date;
};

const MINUTES_SELECT = {
  id: true,
  externalId: true,
  body: true,
  date: true,
  summary: true,
  summaryClaims: true,
  sourceUrl: true,
  pageCount: true,
  parsedAt: true,
  // The receipt (#1450).
  summaryPromptHash: true,
  summaryPromptVersion: true,
  summaryLlmModel: true,
  summaryLlmDigest: true,
  summaryGeneratedAt: true,
} as const;

type MinutesRecord = {
  id: string;
  externalId: string;
  body: string;
  date: Date;
  summary: string | null;
  summaryClaims: unknown;
  sourceUrl: string;
  pageCount: number | null;
  parsedAt: Date | null;
  summaryPromptHash: string | null;
  summaryPromptVersion: string | null;
  summaryLlmModel: string | null;
  summaryLlmDigest: string | null;
  summaryGeneratedAt: Date | null;
};

/** Map a minutes row (summaryClaims is untyped JSON) to the GraphQL model. */
function toMinutesModel(m: MinutesRecord): MinutesModel {
  const claims = Array.isArray(m.summaryClaims)
    ? (m.summaryClaims as MinutesSummaryClaim[]).map((c) => ({
        kind: c.kind as unknown as MinutesClaimKindGQL,
        title: c.title,
        detail: c.detail,
        citation: {
          pageHint: c.citation?.pageHint,
          quote: c.citation?.quote,
        },
        billRefs: c.billRefs ?? [],
        severity: c.severity as unknown as ClaimSeverityGQL | undefined,
      }))
    : [];
  return {
    id: m.id,
    externalId: m.externalId,
    body: m.body,
    date: m.date,
    summary: m.summary ?? undefined,
    claims,
    sourceUrl: m.sourceUrl,
    // The row IS that document, so its URL is the summary's source. No fetch
    // date: a summary is kept when a later fetch fails to re-summarise, so
    // the latest fetch is not necessarily the one it read.
    summaryProvenance: buildAiProvenance(m, 'summary', m.summary, {
      sourceUrl: m.sourceUrl,
    }),
    pageCount: m.pageCount ?? undefined,
    parsedAt: m.parsedAt ?? undefined,
  };
}

type CommitteeRecord = {
  id: string;
  externalId: string;
  name: string;
  type: string;
  candidateName: string | null;
  candidateOffice: string | null;
  propositionId: string | null;
  party: string | null;
  status: string;
  sourceSystem: string;
  sourceUrl: string | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
};

type ContributionRecord = {
  id: string;
  externalId: string;
  /// Null until the cover-page linker attributes the filing (#980).
  committeeId: string | null;
  filingId: string | null;
  donorName: string;
  donorType: string;
  donorEmployer: string | null;
  donorOccupation: string | null;
  donorCity: string | null;
  donorState: string | null;
  donorZip: string | null;
  amount: Prisma.Decimal;
  date: Date;
  electionType: string | null;
  contributionType: string | null;
  sourceSystem: string;
  createdAt: Date;
  updatedAt: Date;
};

/**
 * Project a contribution row onto the fields that may leave the service.
 *
 * An allowlist, deliberately, rather than spreading the row and deleting the
 * sensitive keys: donor employer, occupation and ZIP+4 are withheld (#980), and
 * with a denylist the next PII column added to the Prisma model would flow
 * straight out until someone remembered to exclude it. Here it stays in until
 * someone adds it on purpose.
 */
export function toPublicContribution(item: ContributionRecord) {
  return {
    id: item.id,
    externalId: item.externalId,
    // Non-null by the committeeId filter on every read path; Prisma's type
    // stays nullable because unattributed staging rows exist (#980).
    committeeId: item.committeeId as string,
    filingId: item.filingId ?? undefined,
    donorName: item.donorName,
    donorType: item.donorType,
    donorCity: item.donorCity ?? undefined,
    donorState: item.donorState ?? undefined,
    amount: Number(item.amount),
    date: item.date,
    electionType: item.electionType ?? undefined,
    contributionType: item.contributionType ?? undefined,
    sourceSystem: item.sourceSystem,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

type ExpenditureRecord = {
  id: string;
  externalId: string;
  /// Null until the cover-page linker attributes the filing (#980).
  committeeId: string | null;
  filingId: string | null;
  payeeName: string | null;
  amount: Prisma.Decimal;
  date: Date | null;
  purposeDescription: string | null;
  expenditureCode: string | null;
  candidateName: string | null;
  propositionTitle: string | null;
  supportOrOppose: string | null;
  sourceSystem: string;
  createdAt: Date;
  updatedAt: Date;
};

interface LegislativeActionFeedItem {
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
}

export interface LegislativeActionFeedPage {
  items: LegislativeActionFeedItem[];
  total: number;
  hasMore: boolean;
}

/** A county's board as the query service returns it (#1481). */
export interface CountyBoardRecord {
  fips: string;
  loaded: boolean;
  seatCount: number;
  members: RepresentativeRecord[];
  districtLinesLoaded: boolean;
}

/**
 * RegionQueryService — owns all read/query methods extracted from the monolithic
 * RegionDomainService (issue DEBT-030). Accepts the same optional injections that
 * the query methods need but nothing more.
 */
/** A committee summary as the search union's committee member (#1480). */
function toCommitteeModel(
  c: LegislativeCommitteeListItem,
): LegislativeCommitteeModel {
  return {
    ...c,
    url: c.url ?? undefined,
    description: c.description ?? undefined,
  };
}

@Injectable()
export class RegionQueryService {
  private readonly logger = new Logger(RegionQueryService.name, {
    timestamp: true,
  });

  constructor(
    private readonly db: DbService,
    private readonly cacheService: RegionCacheService,
    @Optional() private readonly propositionFunding?: PropositionFundingService,
    @Optional()
    private readonly legislativeCommittees?: LegislativeCommitteeService,
    @Optional()
    private readonly legislativeCommitteeLinker?: LegislativeCommitteeLinkerService,
    @Optional()
    private readonly representativeFunding?: RepresentativeFundingService,
    @Optional() private readonly searchService?: RegionSearchService,
  ) {}

  /**
   * Search paths hard-require the search service — a missing binding must
   * error loudly, never degrade to unfiltered results (#1153).
   */
  private requireSearchService(): RegionSearchService {
    if (!this.searchService) {
      throw new Error('RegionSearchService is not available');
    }
    return this.searchService;
  }

  // ─── Civics data ──────────────────────────────────────────────────────────────

  /**
   * What a region calls its government (#1557), from its plugin's config.
   * Nothing named where the region has no plugin record.
   */
  async getGovernmentNames(regionId: string): Promise<GovernmentNamesModel> {
    try {
      const plugin = await this.db.regionPlugin.findUnique({
        where: { name: regionId },
        select: { config: true },
      });
      return governmentNamesOf(plugin?.config ?? null);
    } catch (error) {
      // Every page reads regionInfo: a failed lookup leaves the names out,
      // and the copy says something generic, rather than fail the query.
      this.logger.warn(
        `Government names for ${regionId} not read: ${(error as Error).message}`,
      );
      return governmentNamesOf(null);
    }
  }

  async getCivicsData(regionId: string): Promise<CivicsBlockModel | null> {
    const rows = await this.db.civicsBlock.findMany({
      where: { regionId },
      orderBy: { extractedAt: 'desc' },
    });

    if (rows.length === 0) return null;

    const chambers = new Map<string, CivicsBlockModel['chambers'][number]>();
    // A list, not a Map: measure types are de-duplicated in one pass below,
    // because their identity resolves on name OR code rather than a single key.
    const measureTypeCandidates: CivicsBlockModel['measureTypes'] = [];
    // A list, not a Map: stage identity resolves on a normalised form of the
    // id, so grouping needs every candidate in hand (#1341).
    const lifecycleStageCandidates: CivicsBlockModel['lifecycleStages'] = [];
    const glossary = new Map<string, CivicsBlockModel['glossary'][number]>();
    let sessionScheme: CivicsBlockModel['sessionScheme'] | null = null;

    for (const row of rows) {
      const src = row.sourceUrl;
      this.mergeChambers(
        chambers,
        row.chambers as Record<string, unknown>[] | null,
        src,
      );
      this.collectMeasureTypes(
        measureTypeCandidates,
        row.measureTypes as Record<string, unknown>[] | null,
        src,
      );
      this.collectLifecycleStages(
        lifecycleStageCandidates,
        row.lifecycleStages as Record<string, unknown>[] | null,
        src,
      );
      this.mergeGlossary(
        glossary,
        row.glossary as Record<string, unknown>[] | null,
        src,
      );
      if (!sessionScheme) {
        sessionScheme = this.extractSessionScheme(
          row.sessionScheme as Record<string, unknown> | null,
          src,
        );
      }
    }

    const { types: mergedTypes, conflicts } = mergeMeasureTypes(
      measureTypeCandidates,
    );
    const {
      stages: lifecycleStages,
      aliases,
      nameConflicts,
    } = mergeLifecycleStages(lifecycleStageCandidates);

    // Applied AFTER both merges: measure types reference stage ids, so an id
    // that was folded into another has to be rewritten here or the reference
    // dangles (#1341).
    const measureTypes = remapStageIds(mergedTypes, aliases);

    for (const nc of nameConflicts) {
      this.logger.warn(
        { regionId, stage: nc.stage, names: nc.names },
        `Civics merge: lifecycle stage ${nc.stage} arrived under ` +
          `${nc.names.length} different names (${nc.names.join(' / ')}). ` +
          `Serving the most frequent. Previously this was whichever page was ` +
          `extracted last, so the answer changed between syncs.`,
      );
    }
    for (const conflict of conflicts) {
      this.logger.warn(
        {
          regionId,
          measureType: conflict.type,
          disagreements: conflict.disagreements,
        },
        `Civics merge: pages disagree about what ${conflict.type} IS ` +
          `(${conflict.disagreements.join('; ')}). The first copy wins — ` +
          `that is a judgement between contradictory claims, not a ` +
          `de-duplication, so it should not be silent.`,
      );
    }

    if (
      chambers.size === 0 &&
      measureTypes.length === 0 &&
      lifecycleStages.length === 0 &&
      glossary.size === 0
    ) {
      return null;
    }

    return {
      chambers: Array.from(chambers.values()),
      measureTypes,
      lifecycleStages,
      sessionScheme: sessionScheme ?? undefined,
      glossary: Array.from(glossary.values()),
      // One receipt per source page (#1450); items find theirs by sourceUrl.
      sources: rows.map(civicsSourceProvenance),
    };
  }

  private sanitizeCivicsUrl(raw: string | undefined): string | undefined {
    if (!raw) return undefined;
    try {
      const parsed = new URL(raw);
      return parsed.protocol === 'https:' || parsed.protocol === 'http:'
        ? raw
        : undefined;
    } catch {
      return undefined;
    }
  }

  private normalizeCivicText(
    value: unknown,
    fallbackSourceUrl: string,
  ): CivicsBlockModel['glossary'][number]['definition'] {
    if (
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      'verbatim' in value
    ) {
      const v = value as Record<string, unknown>;
      return {
        verbatim: String(v['verbatim'] ?? ''),
        plainLanguage: String(v['plainLanguage'] ?? v['verbatim'] ?? ''),
        sourceUrl: String(v['sourceUrl'] ?? fallbackSourceUrl),
      };
    }
    if (Array.isArray(value)) {
      this.logger.warn(
        `normalizeCivicText received an array value — expected string or CivicText object`,
      );
      return { verbatim: '', plainLanguage: '', sourceUrl: fallbackSourceUrl };
    }
    if (value !== null && value !== undefined && typeof value !== 'string') {
      this.logger.warn(
        `normalizeCivicText received a ${typeof value} value — expected string or CivicText object`,
      );
      return { verbatim: '', plainLanguage: '', sourceUrl: fallbackSourceUrl };
    }
    const text = typeof value === 'string' ? value : '';
    return {
      verbatim: text,
      plainLanguage: text,
      sourceUrl: fallbackSourceUrl,
    };
  }

  private mergeChambers(
    chambers: Map<string, CivicsBlockModel['chambers'][number]>,
    rawC: Record<string, unknown>[] | null,
    src: string,
  ): void {
    if (!rawC) return;
    for (const ch of rawC) {
      const name = String(ch['name'] ?? '');
      if (!name || chambers.has(name)) continue;
      chambers.set(name, {
        name,
        abbreviation: String(ch['abbreviation'] ?? ''),
        size: Number(ch['size'] ?? 0),
        termYears: Number(ch['termYears'] ?? 0),
        leadershipRoles: Array.isArray(ch['leadershipRoles'])
          ? (ch['leadershipRoles'] as string[])
          : [],
        description: this.normalizeCivicText(ch['description'], src),
      });
    }
  }

  /**
   * Collect the measure types from one row, for the merge pass that runs once
   * all rows have been read.
   *
   * Collect-then-merge rather than merge-as-you-go: identity here resolves on
   * name OR code, so a copy can join a group that an earlier copy established
   * under a different alias. Doing that incrementally meant threading an alias
   * index through every call; doing it in one pass over everything keeps the
   * logic pure and testable. See civics-identity.ts.
   */
  private collectMeasureTypes(
    into: CivicsBlockModel['measureTypes'],
    rawM: Record<string, unknown>[] | null,
    src: string,
  ): void {
    if (!rawM) return;
    for (const mt of rawM) {
      const built = this.buildMeasureType(mt, src);
      if (built) into.push(built);
    }
  }

  /**
   * Shape one raw measure type, or `undefined` when it carries no code.
   *
   * The `!code` guard is kept exactly as it was, deliberately: a code-less type
   * would be served with an empty `code` field, and whether that is better than
   * dropping it is a product question this change is not the place to answer.
   * The only behaviour this commit changes is the key entries merge ON.
   */
  private buildMeasureType(
    mt: Record<string, unknown>,
    src: string,
  ): CivicsBlockModel['measureTypes'][number] | undefined {
    const code = String(mt['code'] ?? '');
    const name = String(mt['name'] ?? '');
    if (!code) return undefined;

    return {
      code,
      name,
      chamber: String(mt['chamber'] ?? ''),
      votingThreshold: String(mt['votingThreshold'] ?? 'majority'),
      reachesGovernor: Boolean(mt['reachesGovernor']),
      purpose: this.normalizeCivicText(mt['purpose'], src),
      lifecycleStageIds: Array.isArray(mt['lifecycleStageIds'])
        ? (mt['lifecycleStageIds'] as string[])
        : [],
    };
  }

  private buildCitizenAction(
    rawAction: Record<string, unknown> | null,
    src: string,
  ): CivicsBlockModel['lifecycleStages'][number]['citizenAction'] {
    if (!rawAction) return undefined;
    return {
      verb: String(rawAction['verb'] ?? 'learn'),
      label: this.normalizeCivicText(rawAction['label'], src),
      url: this.sanitizeCivicsUrl(
        (rawAction['url'] as string | undefined) ??
          (rawAction['sourceUrl'] as string | undefined),
      ),
      urgency: String(rawAction['urgency'] ?? 'passive') as
        | 'active'
        | 'passive'
        | 'none',
    };
  }

  /**
   * Collect the lifecycle stages from one row, for the merge pass that runs
   * once every row has been read (#1341).
   *
   * Collect-then-merge for the same reason as measure types: identity here
   * resolves on a normalised form of the id, so a stage can join a group an
   * earlier page established under a different spelling.
   */
  private collectLifecycleStages(
    into: CivicsBlockModel['lifecycleStages'],
    rawL: Record<string, unknown>[] | null,
    src: string,
  ): void {
    if (!rawL) return;
    for (const ls of rawL) {
      const id = String(ls['id'] ?? '');
      if (!id) continue;
      const citizenAction = this.buildCitizenAction(
        ls['citizenAction'] as Record<string, unknown> | null,
        src,
      );
      into.push({
        id,
        name: this.normalizeCivicText(ls['name'], src),
        shortDescription: this.normalizeCivicText(ls['shortDescription'], src),
        longDescription: ls['longDescription']
          ? this.normalizeCivicText(ls['longDescription'], src)
          : undefined,
        statusStringPatterns: Array.isArray(ls['statusStringPatterns'])
          ? (ls['statusStringPatterns'] as string[])
          : [],
        citizenAction,
      });
    }
  }

  private mergeGlossary(
    glossary: Map<string, CivicsBlockModel['glossary'][number]>,
    rawG: Record<string, unknown>[] | null,
    src: string,
  ): void {
    if (!rawG) return;
    for (const ge of rawG) {
      const slug = String(ge['slug'] ?? '');
      if (!slug || glossary.has(slug)) continue;
      glossary.set(slug, {
        term: String(ge['term'] ?? ''),
        slug,
        definition: this.normalizeCivicText(ge['definition'], src),
        longDefinition: ge['longDefinition']
          ? this.normalizeCivicText(ge['longDefinition'], src)
          : undefined,
        relatedTerms: Array.isArray(ge['relatedTerms'])
          ? (ge['relatedTerms'] as string[])
          : [],
      });
    }
  }

  private extractSessionScheme(
    rawS: Record<string, unknown> | null,
    src: string,
  ): CivicsBlockModel['sessionScheme'] | null {
    if (!rawS) return null;
    return {
      cadence: String(rawS['cadence'] ?? 'annual'),
      namingPattern: String(rawS['namingPattern'] ?? ''),
      description: this.normalizeCivicText(rawS['description'], src),
    };
  }

  // ─── Propositions ─────────────────────────────────────────────────────────────

  async getPropositions(
    skip: number = 0,
    take: number = 10,
    search?: string,
    status?: PropositionStatusGQL,
    electionYear?: number,
    regionPluginName?: string,
  ): Promise<PaginatedPropositions> {
    // Search bypasses the region cache: it has no TTL and purges by
    // prefix, so an unbounded per-query keyspace would never evict.
    if (search?.trim()) {
      return this.searchPropositions(
        search,
        { status, electionYear, regionPluginName },
        skip,
        take,
      );
    }

    // deletedAt filter added with #1153: soft-deleted propositions were
    // previously served from this path (the vector path at
    // documents/retrieval.service.ts always excluded them).
    const where = {
      deletedAt: null,
      ...(status && { status }),
      ...(electionYear && { electionDate: electionYearRange(electionYear) }),
      // The discriminator has been on the row since the 2026-09-07
      // migration; this is the first path that can filter on it, which is
      // what turns twelve ingested Sonoma measures from unreachable into
      // listable (#1202).
      ...(regionPluginName && { regionPluginName }),
    };

    return this.cacheService.cachedQuery(
      `propositions:${skip}:${take}:${status ?? ''}:${electionYear ?? ''}:${regionPluginName ?? ''}`,
      async () => {
        const [items, total] = await Promise.all([
          this.db.proposition.findMany({
            where,
            orderBy: [{ electionDate: 'desc' }, { createdAt: 'desc' }],
            skip,
            take: take + 1,
            // Same receipt source as the detail query (#1450).
            include: { sourceVersion: { select: SOURCE_VERSION_REF_SELECT } },
          }),
          this.db.proposition.count({ where }),
        ]);

        const hasMore = items.length > take;
        const paginatedItems = items.slice(0, take);

        return {
          items: paginatedItems.map((item: PropositionRecord) =>
            mapPropositionRecord(item),
          ),
          total,
          hasMore,
        };
      },
    );
  }

  private async searchPropositions(
    search: string,
    filters: PropositionSearchFilters,
    skip: number,
    take: number,
  ): Promise<PaginatedPropositions> {
    const { ids, total } =
      await this.requireSearchService().searchPropositionIds(
        search,
        filters,
        skip,
        take,
      );
    const items = await this.hydratePropositions(ids);
    return { items, total, hasMore: skip + take < total };
  }

  /** Fetch propositions by id, preserving the ranked id order. */
  private async hydratePropositions(
    ids: string[],
  ): Promise<PropositionModel[]> {
    if (ids.length === 0) return [];
    const records = await this.db.proposition.findMany({
      where: { id: { in: ids } },
      include: { sourceVersion: { select: SOURCE_VERSION_REF_SELECT } },
    });
    const byId = new Map(records.map((r) => [r.id, r]));
    return ids
      .map((id) => byId.get(id))
      .filter((r): r is NonNullable<typeof r> => !!r)
      .map((r) => mapPropositionRecord(r));
  }

  async getProposition(id: string) {
    // deletedAt filter added with #1153 for consistency with the list and
    // search paths — a soft-deleted proposition must not stay publicly
    // reachable by direct link.
    return this.db.proposition.findFirst({
      where: { id, deletedAt: null },
      // The receipt's source (#1450): the archived bytes the analysis read.
      // Never the whole SourceVersion row — it holds the document itself.
      include: { sourceVersion: { select: SOURCE_VERSION_REF_SELECT } },
    });
  }

  async getPropositionFunding(
    propositionId: string,
  ): Promise<PropositionFunding | null> {
    if (!this.propositionFunding) return null;
    return this.propositionFunding.getFunding(propositionId);
  }

  async getRepresentativeFunding(
    representativeId: string,
  ): Promise<RepresentativeFunding | null> {
    if (!this.representativeFunding) return null;
    return this.representativeFunding.getFunding(representativeId);
  }

  // ─── Meetings ─────────────────────────────────────────────────────────────────

  async getMeetings(
    skip: number = 0,
    take: number = 10,
    body?: string,
  ): Promise<PaginatedMeetings> {
    // `body` is an interim jurisdiction discriminator until meetings carry
    // a real one (#1139). The table mixes 507 county board meetings with 13
    // legislative ones, and a caller that wanted only county business had
    // to take a date-ordered page and filter it client-side — so a burst of
    // Assembly meetings could push every board meeting out of the window
    // and empty a county surface while hundreds existed. Narrowing here
    // makes the caller's scope a property of the query instead of a
    // property of what happened to be recent.
    const where = body ? { body } : {};
    return this.cacheService.cachedQuery(
      `meetings:${skip}:${take}:${body ?? 'all'}`,
      async () => {
        const [items, total] = await Promise.all([
          this.db.meeting.findMany({
            where,
            orderBy: { scheduledAt: 'desc' },
            skip,
            take: take + 1,
          }),
          this.db.meeting.count({ where }),
        ]);

        const hasMore = items.length > take;
        const paginatedItems = items.slice(0, take);

        return {
          items: paginatedItems.map((item: MeetingRecord) => ({
            ...item,
            location: item.location ?? undefined,
            agendaUrl: item.agendaUrl ?? undefined,
            videoUrl: item.videoUrl ?? undefined,
          })),
          total,
          hasMore,
        };
      },
    );
  }

  async getMeeting(id: string) {
    return this.db.meeting.findUnique({ where: { id } });
  }

  // ─── Minutes ──────────────────────────────────────────────────────────────────

  async getMinutes(
    skip: number = 0,
    take: number = 10,
    body?: string,
  ): Promise<PaginatedMinutes> {
    const where = { isActive: true, ...(body ? { body } : {}) };
    const [items, total] = await Promise.all([
      this.db.minutes.findMany({
        where,
        orderBy: { date: 'desc' },
        skip,
        take: take + 1,
        select: MINUTES_SELECT,
      }),
      this.db.minutes.count({ where }),
    ]);
    const hasMore = items.length > take;
    return {
      items: items.slice(0, take).map((m) => toMinutesModel(m)),
      total,
      hasMore,
    };
  }

  async getMinutesById(id: string): Promise<MinutesModel | null> {
    const m = await this.db.minutes.findUnique({
      where: { id },
      select: MINUTES_SELECT,
    });
    return m ? toMinutesModel(m) : null;
  }

  // ─── Representatives ──────────────────────────────────────────────────────────

  async getRepresentatives(
    skip: number = 0,
    take: number = 10,
    chamber?: string,
  ): Promise<PaginatedRepresentatives> {
    return this.cacheService.cachedQuery(
      `representatives:${skip}:${take}:${chamber ?? 'all'}`,
      async () => {
        const where = chamber ? { chamber } : undefined;

        const [items, total] = await Promise.all([
          this.db.representative.findMany({
            where,
            orderBy: [{ chamber: 'asc' }, { lastName: 'asc' }],
            skip,
            take: take + 1,
          }),
          this.db.representative.count({ where }),
        ]);

        const hasMore = items.length > take;
        const paginatedItems = items.slice(0, take);

        return {
          items: paginatedItems.map((item: RepresentativeRecord) => ({
            ...item,
            party: item.party ?? undefined,
            photoUrl: item.photoUrl ?? undefined,
            contactInfo: (item.contactInfo as ContactInfoModel) ?? undefined,
            committees:
              (item.committees as CommitteeAssignmentModel[]) ?? undefined,
            committeesSummary: item.committeesSummary ?? undefined,
            bio: item.bio ?? undefined,
            bioSource: item.bioSource ?? undefined,
            bioClaims: Array.isArray(item.bioClaims)
              ? (item.bioClaims as unknown as BioClaimModel[])
              : undefined,
          })),
          total,
          hasMore,
        };
      },
    );
  }

  async getRepresentative(id: string) {
    return this.db.representative.findUnique({
      where: { id },
      // The bio receipt's source (#1450). Never the whole SourceVersion row —
      // it holds the document itself.
      include: { sourceVersion: { select: SOURCE_VERSION_REF_SELECT } },
    });
  }

  async getRepresentativesByDistricts(
    congressionalDistrict?: string,
    stateSenatorialDistrict?: string,
    stateAssemblyDistrict?: string,
  ): Promise<RepresentativeRecord[]> {
    const buildConditions = (
      chamber: string,
      raw?: string,
    ): { chamber: string; district: string }[] => {
      if (!raw) return [];
      const padded = this.extractDistrictNumber(raw);
      if (!padded) return [];
      const unpadded = String(Number.parseInt(padded, 10));
      return [
        { chamber, district: padded },
        { chamber, district: unpadded },
      ];
    };

    const conditions = [
      ...buildConditions('Assembly', stateAssemblyDistrict),
      ...buildConditions('Senate', stateSenatorialDistrict),
    ];

    if (conditions.length === 0) return [];

    return this.db.representative.findMany({
      where: {
        OR: conditions.map((c) => ({
          chamber: c.chamber,
          district: c.district,
        })),
      },
      orderBy: [{ chamber: 'asc' }, { lastName: 'asc' }],
    });
  }

  async getRepresentativesByCounty(
    countyRegionId: string,
  ): Promise<RepresentativeRecord[]> {
    return this.db.representative.findMany({
      where: {
        regionId: countyRegionId,
        chamber: 'Board of Supervisors',
        deletedAt: null,
      },
      orderBy: [{ district: 'asc' }, { lastName: 'asc' }],
    });
  }

  private extractDistrictNumber(districtString: string): string | null {
    const match = districtString.match(/(\d+)/);
    if (!match) return null;
    return match[1].padStart(2, '0');
  }

  // ─── Representative activity (issue #665) ────────────────────────────────────

  async getRepresentativeActivityStats(
    representativeId: string,
    sinceDays: number = 90,
  ): Promise<{
    presentSessionDays: number;
    totalSessionDays: number;
    absenceDays: number;
    amendments: number;
    committeeHearings: number;
    committeeReports: number;
    resolutions: number;
    votes: number;
    speeches: number;
  }> {
    const rep = await this.db.representative.findUnique({
      where: { id: representativeId },
      select: { chamber: true },
    });
    if (!rep) {
      return {
        presentSessionDays: 0,
        totalSessionDays: 0,
        absenceDays: 0,
        amendments: 0,
        committeeHearings: 0,
        committeeReports: 0,
        resolutions: 0,
        votes: 0,
        speeches: 0,
      };
    }

    const since = this.windowSince(sinceDays);
    const repWhere = { representativeId, date: { gte: since } };

    const [counts, presentDays, absenceDays, totalSessionDays] =
      await Promise.all([
        this.actionCountsByType(repWhere),
        this.distinctActionDates({
          ...repWhere,
          actionType: 'presence',
          position: 'yes',
        }),
        this.distinctActionDates({
          ...repWhere,
          actionType: 'presence',
          position: 'absent',
        }),
        this.distinctActionDates({
          body: rep.chamber,
          actionType: 'presence',
          date: { gte: since },
        }),
      ]);

    return {
      presentSessionDays: presentDays,
      totalSessionDays: totalSessionDays,
      absenceDays: absenceDays,
      amendments: counts.get('amendment') ?? 0,
      committeeHearings: counts.get('committee_hearing') ?? 0,
      committeeReports: counts.get('committee_report') ?? 0,
      resolutions: counts.get('resolution') ?? 0,
      votes: counts.get('vote') ?? 0,
      speeches: counts.get('speech') ?? 0,
    };
  }

  async getRepresentativeActivity(args: {
    representativeId: string;
    actionTypes?: string[];
    includePresenceYes?: boolean;
    skip?: number;
    take?: number;
  }): Promise<LegislativeActionFeedPage> {
    const where: Record<string, unknown> = this.buildActionFeedWhere({
      representativeId: args.representativeId,
      actionTypes: args.actionTypes,
    });
    if (!args.includePresenceYes && !args.actionTypes?.includes('presence')) {
      where.NOT = { AND: [{ actionType: 'presence' }, { position: 'yes' }] };
    }
    return this.paginateLegislativeActions(where, args.skip, args.take);
  }

  async getMinutesPassage(actionId: string): Promise<{
    actionId: string;
    minutesExternalId: string;
    body: string;
    date: Date;
    sourceUrl: string;
    passageStart: number;
    passageEnd: number;
    passageText: string;
    sectionContext?: string;
  } | null> {
    const action = await this.db.legislativeAction.findUnique({
      where: { id: actionId },
      include: {
        minutes: {
          select: {
            externalId: true,
            body: true,
            date: true,
            sourceUrl: true,
            rawText: true,
          },
        },
      },
    });
    if (!action || !action.minutes.rawText) return null;
    if (action.passageStart === null || action.passageEnd === null) return null;

    const raw = action.minutes.rawText;
    const PASSAGE_CAP = 1024;
    const CONTEXT_HALF = 500;

    const start = Math.max(0, action.passageStart);
    const cappedEnd = Math.min(raw.length, start + PASSAGE_CAP);
    const end = Math.min(action.passageEnd, cappedEnd);
    const passageText = raw.slice(start, end);

    const ctxStart = this.snapToWhitespace(
      raw,
      Math.max(0, start - CONTEXT_HALF),
      'back',
    );
    const ctxEnd = this.snapToWhitespace(
      raw,
      Math.min(raw.length, end + CONTEXT_HALF),
      'forward',
    );
    const sectionContext = raw.slice(ctxStart, ctxEnd);

    return {
      actionId: action.id,
      minutesExternalId: action.minutes.externalId,
      body: action.minutes.body,
      date: action.minutes.date,
      sourceUrl: action.minutes.sourceUrl,
      passageStart: start,
      passageEnd: end,
      passageText,
      sectionContext:
        sectionContext === passageText ? undefined : sectionContext,
    };
  }

  private snapToWhitespace(
    text: string,
    idx: number,
    direction: 'back' | 'forward',
  ): number {
    if (direction === 'back') {
      const probe = Math.max(0, idx);
      if (probe === 0) return 0;
      for (let i = probe; i > Math.max(0, probe - 50); i--) {
        if (/\s/.test(text[i])) return i + 1;
      }
      return probe;
    }
    const probe = Math.min(text.length, idx);
    if (probe === text.length) return probe;
    for (let i = probe; i < Math.min(text.length, probe + 50); i++) {
      if (/\s/.test(text[i])) return i;
    }
    return probe;
  }

  // ─── Committee activity ───────────────────────────────────────────────────────

  async getCommitteeActivityStats(
    committeeId: string,
    sinceDays: number = 90,
  ): Promise<{
    hearings: number;
    reports: number;
    amendments: number;
    distinctBills: number;
  }> {
    const since = this.windowSince(sinceDays);
    const cmtWhere = { committeeId, date: { gte: since } };

    const [counts, distinctBills] = await Promise.all([
      this.actionCountsByType(cmtWhere),
      this.db.legislativeAction.findMany({
        where: { ...cmtWhere, propositionId: { not: null } },
        distinct: ['propositionId'],
        select: { propositionId: true },
      }),
    ]);

    return {
      hearings: counts.get('committee_hearing') ?? 0,
      reports: counts.get('committee_report') ?? 0,
      amendments: counts.get('amendment') ?? 0,
      distinctBills: distinctBills.length,
    };
  }

  async getCommitteeActivity(args: {
    committeeId: string;
    actionTypes?: string[];
    skip?: number;
    take?: number;
  }): Promise<LegislativeActionFeedPage> {
    const where = this.buildActionFeedWhere({
      committeeId: args.committeeId,
      actionTypes: args.actionTypes,
    });
    return this.paginateLegislativeActions(where, args.skip, args.take);
  }

  /**
   * Reverse-chronological feed of LegislativeActions linked to a Bill
   * via the canonical `billId` FK populated by the linker (issue #666).
   * Mirrors {@link getCommitteeActivity}; no presence-row filtering
   * needed (presence actions aren't bill-attributed).
   */
  async getBillActivity(args: {
    billId: string;
    actionTypes?: string[];
    skip?: number;
    take?: number;
  }): Promise<LegislativeActionFeedPage> {
    const where = this.buildActionFeedWhere({
      billId: args.billId,
      actionTypes: args.actionTypes,
    });
    return this.paginateLegislativeActions(where, args.skip, args.take);
  }

  // ─── Legislative committee getters ───────────────────────────────────────────

  async listLegislativeCommittees(args: {
    skip: number;
    take: number;
    chamber?: string;
    nameFilter?: string;
  }): Promise<PaginatedLegislativeCommitteesShape> {
    if (!this.legislativeCommittees) {
      return { items: [], total: 0, hasMore: false };
    }
    return this.legislativeCommittees.list(args);
  }

  async getLegislativeCommittee(
    id: string,
  ): Promise<LegislativeCommitteeDetail | null> {
    if (!this.legislativeCommittees) return null;
    return this.legislativeCommittees.getDetail(id);
  }

  async resolveLegislativeCommitteeIds(
    chamber: string,
    committees: ReadonlyArray<{ name?: string | null }>,
  ): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    if (!this.legislativeCommitteeLinker) return result;

    const externalIdByName = new Map<string, string>();
    for (const c of committees) {
      const rawName = c?.name?.trim();
      if (!rawName) continue;
      const externalId = this.legislativeCommitteeLinker.externalIdFor(
        chamber,
        rawName,
      );
      if (externalId) externalIdByName.set(rawName, externalId);
    }
    if (externalIdByName.size === 0) return result;

    const rows = await this.db.legislativeCommittee.findMany({
      where: {
        deletedAt: null,
        externalId: { in: Array.from(new Set(externalIdByName.values())) },
      },
      select: { id: true, externalId: true },
    });
    const idByExternalId = new Map(rows.map((r) => [r.externalId, r.id]));
    for (const [rawName, externalId] of externalIdByName) {
      const id = idByExternalId.get(externalId);
      if (id) result.set(rawName, id);
    }
    return result;
  }

  // ─── Campaign finance getters ─────────────────────────────────────────────────

  async getCommittees(
    skip: number = 0,
    take: number = 10,
    sourceSystem?: string,
  ): Promise<PaginatedCommittees> {
    const where: Record<string, unknown> = {};
    if (sourceSystem) where.sourceSystem = sourceSystem;
    const whereClause = Object.keys(where).length > 0 ? where : undefined;

    const [items, total] = await Promise.all([
      this.db.committee.findMany({
        where: whereClause,
        orderBy: [{ name: 'asc' }],
        skip,
        take: take + 1,
      }),
      this.db.committee.count({ where: whereClause }),
    ]);

    const hasMore = items.length > take;
    const paginatedItems = items.slice(0, take);

    return {
      items: paginatedItems.map((item: CommitteeRecord) => ({
        ...item,
        // NOT a bare passthrough (#1365): `candidate_name` is a cover-page
        // value and names someone unrelated on 17.7% of committees.
        ...committeeCandidateFields(item),
        propositionId: item.propositionId ?? undefined,
        party: item.party ?? undefined,
        sourceUrl: item.sourceUrl ?? undefined,
      })),
      total,
      hasMore,
    };
  }

  async getCommittee(id: string) {
    return this.db.committee.findUnique({ where: { id } });
  }

  async getContributions(
    skip: number = 0,
    take: number = 10,
    committeeId?: string,
    sourceSystem?: string,
  ): Promise<PaginatedContributions> {
    // Only surface attributed contributions: RCPT_CD line items sit with a null
    // committeeId until the cover-page linker resolves filingId -> recipient
    // (#980). Unresolved rows are staging, not public money-trail data, and the
    // GraphQL committeeId is non-null — exclude them, as IEs do (#955).
    const where: Record<string, unknown> = { committeeId: { not: null } };
    // Overwriting the guard is safe *only* because an explicit id is non-null,
    // which is strictly narrower. A future filter on a nullable column (e.g.
    // filingId) must merge rather than replace.
    if (committeeId) where.committeeId = committeeId;
    if (sourceSystem) where.sourceSystem = sourceSystem;
    const whereClause = where;

    const [items, total] = await Promise.all([
      this.db.contribution.findMany({
        where: whereClause,
        orderBy: [{ date: 'desc' }, { amount: 'desc' }],
        skip,
        take: take + 1,
      }),
      this.db.contribution.count({ where: whereClause }),
    ]);

    const hasMore = items.length > take;
    const paginatedItems = items.slice(0, take);

    return {
      items: paginatedItems.map(toPublicContribution),
      total,
      hasMore,
    };
  }

  async getContribution(id: string) {
    // findFirst (not findUnique) so we can also require a resolved committee —
    // an unattributed RCPT staging row is treated as not-found for GraphQL,
    // mirroring getIndependentExpenditure (#980).
    return this.db.contribution.findFirst({
      where: { id, committeeId: { not: null } },
    });
  }

  async getExpenditures(
    skip: number = 0,
    take: number = 10,
    committeeId?: string,
    sourceSystem?: string,
  ): Promise<PaginatedExpenditures> {
    // Same as contributions above: EXPN_CD line items are unattributed until the
    // cover-page linker resolves filingId -> spender (#980).
    // Payments made only (#1367). The list must not show rows the totals
    // exclude, or a reader can sum the page and fail to reach the figure above
    // it — Schedule D summaries and Schedule G sub-itemizations restate
    // payments already listed. Contributions and independent expenditures are
    // separate tables and are deliberately untouched.
    const where: Record<string, unknown> = {
      committeeId: { not: null },
      ...spentScheduleFilter(),
    };
    // Overwriting the guard is safe *only* because an explicit id is non-null,
    // which is strictly narrower. A future filter on a nullable column (e.g.
    // filingId) must merge rather than replace.
    if (committeeId) where.committeeId = committeeId;
    if (sourceSystem) where.sourceSystem = sourceSystem;
    const whereClause = where;

    const [items, total] = await Promise.all([
      this.db.expenditure.findMany({
        where: whereClause,
        // `nulls: 'last'` is load-bearing (#991). Postgres sorts NULLS FIRST
        // on DESC, and 5,232,951 expenditures have no reported date — without
        // this, page one of every listing is undated rows and the most recent
        // spending becomes unreachable.
        //
        // It also makes `expenditures_date_idx` unusable for this ordering: a
        // default B-tree is (date ASC NULLS LAST), readable forward as
        // ASC NULLS LAST or backward as DESC NULLS FIRST, and DESC NULLS LAST
        // is neither. Measured on 4.84M rows, the plan went from a 0.147 ms
        // backward index scan to a 1065 ms parallel seq scan + sort.
        // `expenditures_date_desc_amount_idx` (migration
        // 20261012233000_expenditure_null_aware_indexes) matches this ORDER BY
        // exactly and restores it to 0.279 ms. Changing this ordering means
        // changing that index.
        //
        // `id` is the tiebreaker, and it is not decoration: 5.2M rows will
        // share `date = NULL` with heavy duplication in `amount`, and without
        // a unique final key the sort is not reproducible between queries —
        // offset pagination would show the same expenditure on two pages and
        // skip others entirely.
        orderBy: [
          { date: { sort: 'desc', nulls: 'last' } },
          { amount: 'desc' },
          { id: 'asc' },
        ],
        skip,
        take: take + 1,
      }),
      this.db.expenditure.count({ where: whereClause }),
    ]);

    const hasMore = items.length > take;
    const paginatedItems = items.slice(0, take);

    return {
      items: paginatedItems.map((item: ExpenditureRecord) => ({
        ...item,
        // Non-null by the committeeId filter above; Prisma's type stays nullable.
        committeeId: item.committeeId as string,
        amount: Number(item.amount),
        purposeDescription: item.purposeDescription ?? undefined,
        expenditureCode: item.expenditureCode ?? undefined,
        candidateName: item.candidateName ?? undefined,
        propositionTitle: item.propositionTitle ?? undefined,
        supportOrOppose: item.supportOrOppose ?? undefined,
        // Nullable since #991. Converted to undefined at this boundary like
        // every other optional field — GraphQL omits an absent field, which is
        // what "the filer reported none" should look like over the wire.
        payeeName: item.payeeName ?? undefined,
        date: item.date ?? undefined,
      })),
      total,
      hasMore,
    };
  }

  async getExpenditure(id: string) {
    // Same as getContribution: unattributed EXPN staging rows read as not-found.
    return this.db.expenditure.findFirst({
      where: { id, committeeId: { not: null } },
    });
  }

  async getIndependentExpenditures(
    skip: number = 0,
    take: number = 10,
    committeeId?: string,
    supportOrOppose?: string,
    sourceSystem?: string,
  ): Promise<PaginatedIndependentExpenditures> {
    // Only surface resolved IEs: S496 line items sit with a null committeeId
    // until IndependentExpenditureLinkerService attributes them (#955).
    // Unresolved rows are staging, not public money-trail data, and the GraphQL
    // committeeId is non-null — exclude them from every IE query.
    const where: Record<string, unknown> = { committeeId: { not: null } };
    if (committeeId) where.committeeId = committeeId;
    if (supportOrOppose) where.supportOrOppose = supportOrOppose;
    if (sourceSystem) where.sourceSystem = sourceSystem;
    const whereClause = where;

    const [items, total] = await Promise.all([
      this.db.independentExpenditure.findMany({
        where: whereClause,
        orderBy: [{ date: 'desc' }, { amount: 'desc' }],
        skip,
        take: take + 1,
      }),
      this.db.independentExpenditure.count({ where: whereClause }),
    ]);

    const hasMore = items.length > take;
    const paginatedItems = items.slice(0, take);

    return {
      items: paginatedItems.map((item) => ({
        ...item,
        // Non-null by the committeeId filter above; Prisma's type stays nullable.
        committeeId: item.committeeId as string,
        amount: Number(item.amount),
        candidateName: item.candidateName ?? undefined,
        propositionTitle: item.propositionTitle ?? undefined,
        electionDate: item.electionDate ?? undefined,
        description: item.description ?? undefined,
      })),
      total,
      hasMore,
    };
  }

  async getIndependentExpenditure(id: string) {
    // findFirst (not findUnique) so we can also require a resolved committee —
    // an unresolved S496 staging row is treated as not-found for GraphQL (#955).
    return this.db.independentExpenditure.findFirst({
      where: { id, committeeId: { not: null } },
    });
  }

  // ─── County supervisors ───────────────────────────────────────────────────────

  async getMyCountySupervisors(
    userId: string,
  ): Promise<RepresentativeRecord[]> {
    const countyJurisdiction = await this.db.userJurisdiction.findFirst({
      where: {
        userId,
        userAddress: { isPrimary: true },
        jurisdiction: { type: 'COUNTY', ...inEffectWhere() },
      },
      include: { jurisdiction: { select: { fipsCode: true } } },
    });

    const fipsCode = countyJurisdiction?.jurisdiction?.fipsCode;
    if (!fipsCode) return [];

    return this.supervisorsFor(fipsCode, async () => {
      const supDistrict = await this.db.userJurisdiction.findFirst({
        where: {
          userId,
          userAddress: { isPrimary: true },
          jurisdiction: {
            type: 'COUNTY_SUPERVISOR_DISTRICT',
            ...inEffectWhere(),
          },
        },
        include: { jurisdiction: { select: { name: true } } },
      });
      return supDistrict?.jurisdiction?.name;
    });
  }

  /**
   * The same answer as {@link getMyCountySupervisors}, for a visitor without
   * an account (#1456): their districts arrive as the jurisdiction ids their
   * device kept, not as a saved address.
   *
   * Unknown ids drop out, as in `jurisdictionsByIds`. If the ids name more
   * than one county, which no real location does, the first by FIPS wins,
   * so the answer is at least stable.
   */
  async getCountySupervisorsAt(
    jurisdictionIds: readonly string[],
  ): Promise<RepresentativeRecord[]> {
    if (jurisdictionIds.length === 0) return [];
    const rows = await this.db.jurisdiction.findMany({
      where: {
        id: { in: [...new Set(jurisdictionIds)] },
        type: { in: ['COUNTY', 'COUNTY_SUPERVISOR_DISTRICT'] },
        ...inEffectWhere(),
      },
      select: { type: true, fipsCode: true, name: true },
      orderBy: [{ fipsCode: 'asc' }, { name: 'asc' }],
    });

    const fipsCode = rows.find((r) => r.type === 'COUNTY')?.fipsCode;
    if (!fipsCode) return [];

    const supDistrictName = rows.find(
      (r) => r.type === 'COUNTY_SUPERVISOR_DISTRICT',
    )?.name;
    return this.supervisorsFor(fipsCode, async () => supDistrictName);
  }

  /**
   * A county's Board of Supervisors, narrowed to one seat when the reader's
   * supervisorial district is known. Shared by the signed-in and visitor
   * paths so the #1136 matching lives in one place.
   *
   * `supDistrictName` is a thunk so the signed-in path still skips that
   * lookup when the county plugin is off.
   */
  private async supervisorsFor(
    fipsCode: string,
    supDistrictName: () => Promise<string | undefined>,
  ): Promise<RepresentativeRecord[]> {
    const supervisors = await this.boardRosterFor(fipsCode);
    if (supervisors.length === 0) return [];

    // Filter to the reader's own supervisorial district when one has
    // resolved (#1136). Boundaries are county-published and ingested
    // county by county, so most counties have none yet — and for them the
    // whole board comes back, exactly as before. Degrading to ALL supervisors
    // is honest ("your Board of Supervisors"); showing one arbitrary
    // supervisor as "yours" is not, which is the bug this closes.
    const districtName = await supDistrictName();
    if (!districtName) return supervisors;

    // Digit-extraction on BOTH sides: the jurisdiction says "Sonoma County
    // Supervisorial District 5", the roster row says district "5" (some
    // sources zero-pad). extractDistrictNumber normalizes to two digits.
    const userDistrict = this.extractDistrictNumber(districtName);
    if (!userDistrict) return supervisors;

    const own = supervisors.filter(
      (rep) =>
        rep.district !== null &&
        this.extractDistrictNumber(rep.district) === userDistrict,
    );
    // A resolved district that matches no roster row means the boundary data
    // and the scraped roster disagree — return the board rather than nobody.
    return own.length > 0 ? own : supervisors;
  }

  /**
   * A county's whole board, for any county (#1481): the roster, its seat
   * count, and whether the district lines are drawn. The roster comes from
   * {@link boardRosterFor}, as the reader-specific paths' does, so a county
   * reads the same board however it's asked for.
   *
   * "Lines drawn" means the county's own map frame holds supervisorial
   * districts (#1475): exactly what a page can draw, keyed by the frame's
   * county rather than by any naming convention in the district codes.
   */
  async getCountyBoard(fipsCode: string): Promise<CountyBoardRecord> {
    // Under `representatives:`, so a roster sync's invalidation of that
    // prefix clears it with the rest; the region cache's TTL covers a
    // reshaped county, which happens far less often.
    return this.cacheService.cachedQuery(
      `representatives:countyBoard:${fipsCode}`,
      () => this.readCountyBoard(fipsCode),
    );
  }

  private async readCountyBoard(fipsCode: string): Promise<CountyBoardRecord> {
    const [members, districtShapes] = await Promise.all([
      this.boardRosterFor(fipsCode),
      this.db.jurisdictionShape.count({
        where: {
          frame: { jurisdiction: { fipsCode, type: 'COUNTY' } },
          jurisdiction: {
            type: 'COUNTY_SUPERVISOR_DISTRICT',
            ...inEffectWhere(),
          },
        },
      }),
    ]);
    return {
      fips: fipsCode,
      loaded: members.length > 0,
      seatCount: members.length,
      members,
      districtLinesLoaded: districtShapes > 0,
    };
  }

  /**
   * The board roster for a county, by the region plugin its FIPS code names.
   * Empty when no plugin covers the county or it is switched off.
   */
  private async boardRosterFor(
    fipsCode: string,
  ): Promise<RepresentativeRecord[]> {
    const regionId = await this.regionIdForCounty(fipsCode);
    return regionId ? this.getRepresentativesByCounty(regionId) : [];
  }

  /**
   * The region a county's own records are filed under: the name of the
   * enabled region plugin its FIPS code names, or null when none covers it.
   * The one place a county code becomes a region key, for the board (#1481)
   * and the meetings (#1482) alike.
   */
  private async regionIdForCounty(fipsCode: string): Promise<string | null> {
    return (await this.regionForCounty(fipsCode))?.name ?? null;
  }

  /** The enabled region plugin covering a county, with its config, or null. */
  private async regionForCounty(
    fipsCode: string,
  ): Promise<{ name: string; config: unknown } | null> {
    const plugin = await this.db.regionPlugin.findUnique({
      where: { fipsCode },
      select: { name: true, enabled: true, config: true },
    });
    return plugin?.enabled
      ? { name: plugin.name, config: plugin.config }
      : null;
  }

  // ─── Meetings by county (#1482) ─────────────────────────────────────────────

  /**
   * A county's next meetings, soonest first. Empty when no region covers the
   * county. Not cached: "upcoming" moves with the clock, and a cached list
   * would keep showing a meeting for hours after it began. The read is one
   * plugin lookup and an indexed range on (region_id, scheduled_at).
   */
  async getUpcomingMeetings(
    fipsCode: string,
    take: number,
    now: Date = new Date(),
  ) {
    const region = await this.regionForCounty(fipsCode);
    if (!region) return [];
    // The agendas' language rides with each meeting (#1495), from config.
    const publicCommentLanguage = publicCommentLanguageOf(region.config);
    const meetings = await this.db.meeting.findMany({
      where: {
        regionId: region.name,
        deletedAt: null,
        scheduledAt: { gte: now },
      },
      orderBy: { scheduledAt: 'asc' },
      take,
    });
    return meetings.map((meeting) => ({ ...meeting, publicCommentLanguage }));
  }

  /**
   * How many meetings a county has held since a date, for the
   * civic-activity theme (#1490), with its record's source and when it was
   * last written. Meetings still to come aren't counted: they haven't been
   * held.
   *
   * Null when no region covers the county, or when its record doesn't reach
   * back to `since`: a source that lists only recent meetings would
   * otherwise give a count short of the truth, and "not in the record" is a
   * different answer from few meetings (§3).
   */
  async getMeetingsCount(
    fipsCode: string,
    since: Date,
    now: Date = new Date(),
  ): Promise<MeetingsCountRecord | null> {
    const plugin = await this.regionForCounty(fipsCode);
    if (!plugin) return null;
    const regionId = plugin.name;
    const record = await this.db.meeting.aggregate({
      where: { regionId, deletedAt: null },
      _min: { scheduledAt: true },
      _max: { updatedAt: true },
    });
    const earliest = record._min.scheduledAt;
    const retrievedAt = record._max.updatedAt;
    // The record must start by `since`. That rules out a source listing
    // only recent meetings; it can't rule out a gap in the middle (a run of
    // failed syncs), which the retrieved date beside the figure exposes.
    if (!earliest || !retrievedAt || earliest > since) return null;
    const count = await this.db.meeting.count({
      where: {
        regionId,
        deletedAt: null,
        scheduledAt: { gte: since, lte: now },
      },
    });
    return {
      fips: fipsCode,
      since,
      count,
      sourceUrl: meetingsSourceOf(plugin.config),
      retrievedAt,
    };
  }

  // ─── Measures by county (#1483) ─────────────────────────────────────────────

  /**
   * A county's measures on its most recent ballots, newest first.
   *
   * `loaded` is whether the county's measures are in the record: an enabled
   * plugin covers the county, and either its measures are on file or the
   * pipeline has completed a run of its measures source. The run is what
   * tells a county whose source had no measures from one never read; the
   * rows cover a county loaded before runs were recorded. Neither config
   * (every county declares a source) nor archived documents (only detail
   * pages are archived, best effort) can say it.
   *
   * Not cached: two indexed reads per county, like the meetings, and the
   * region cache's JSON round trip would hand the DateTime scalar strings.
   */
  async getCountyMeasures(
    fipsCode: string,
    elections: number,
  ): Promise<CountyMeasuresRecord> {
    const notLoaded: CountyMeasuresRecord = {
      fips: fipsCode,
      loaded: false,
      elections: [],
    };
    const scope = await this.measuresScopeFor(fipsCode);
    if (!scope) return notLoaded;

    const ballots = await this.recentBallots(scope.pluginName, elections);
    if (ballots.length === 0 && !(await this.measuresInRecord(scope))) {
      return notLoaded;
    }
    return { fips: fipsCode, loaded: true, elections: ballots };
  }

  /**
   * Whether a county's measures are in the record, the one rule countyMeasures
   * and nextElection share: a completed run of its measures source, or dated
   * measures on file (from before runs were recorded).
   */
  private async measuresInRecord(scope: {
    pluginName: string;
    runRegionId: string;
  }): Promise<boolean> {
    if (await this.measuresRunCompleted(scope)) return true;
    const dated = await this.db.proposition.count({
      where: {
        regionPluginName: scope.pluginName,
        deletedAt: null,
        electionDate: { not: null },
      },
    });
    return dated > 0;
  }

  /**
   * The two names a county's measures go by: the plugin's, on each row it
   * writes, and its config's `regionId`, on each pipeline run (they match by
   * convention, which nothing enforces). Null when no enabled plugin covers
   * the county.
   */
  private async measuresScopeFor(
    fipsCode: string,
  ): Promise<{ pluginName: string; runRegionId: string } | null> {
    const plugin = await this.db.regionPlugin.findUnique({
      where: { fipsCode },
      select: { name: true, enabled: true, config: true },
    });
    if (!plugin?.enabled) return null;
    const config = plugin.config as { regionId?: unknown } | null;
    const runRegionId =
      typeof config?.regionId === 'string' && config.regionId !== ''
        ? config.regionId
        : plugin.name;
    return { pluginName: plugin.name, runRegionId };
  }

  /** Whether the pipeline has completed a run of the county's measures source. */
  private async measuresRunCompleted(scope: {
    runRegionId: string;
  }): Promise<boolean> {
    const run = await this.db.pipelineExecution.findFirst({
      where: {
        regionId: scope.runRegionId,
        dataType: DataType.PROPOSITIONS,
        status: 'completed',
      },
      select: { id: true },
    });
    return run !== null;
  }

  /**
   * The measures on a region's most recent ballots. A ballot is a calendar
   * day (UTC), so one election written at two times of day stays one ballot.
   */
  private async recentBallots(
    pluginName: string,
    elections: number,
  ): Promise<CountyBallotRecord[]> {
    const scope = {
      regionPluginName: pluginName,
      deletedAt: null,
      electionDate: { not: null },
    };
    const dated = await this.db.proposition.findMany({
      where: scope,
      distinct: ['electionDate'],
      select: { electionDate: true },
    });
    const days = recentElectionDays(
      dated.map((d) => d.electionDate as Date),
      elections,
    );
    if (days.length === 0) return [];

    const rows = await this.db.proposition.findMany({
      where: {
        ...scope,
        OR: days.map((day) => ({ electionDate: dayRange(day) })),
      },
      include: { sourceVersion: { select: SOURCE_VERSION_REF_SELECT } },
    });
    return groupIntoBallots(rows.map((r) => mapPropositionRecord(r)));
  }

  // ─── Next election (#1497) ──────────────────────────────────────────────────

  /**
   * The soonest election on or after today, in the state's own time, that a
   * county's voters face: statewide, or the county's own special election if
   * sooner (statewide first on the same day). Null when the calendar holds
   * none, so the page shows nothing rather than a guess.
   *
   * Not cached: "today" moves, and the record holds instants.
   */
  async getNextElection(
    fipsCode: string,
    now: Date = new Date(),
  ): Promise<NextElectionRecord | null> {
    const stateFips = fipsCode.slice(0, 2);
    const today = calendarDay(now, await this.timeZoneOfState(stateFips));
    const election = await this.db.electionDate.findFirst({
      where: {
        stateFips,
        OR: [{ fips: null }, { fips: fipsCode }],
        date: { gte: new Date(`${today}T00:00:00.000Z`) },
      },
      // Statewide first on the same day, then a fixed order, so the same
      // calendar always gives the same answer.
      orderBy: [
        { date: 'asc' },
        { fips: { sort: 'asc', nulls: 'first' } },
        { kind: 'asc' },
        { id: 'asc' },
      ],
    });
    if (!election) return null;

    const day = electionDay(election.date);
    const ballot = await this.measuresOnDay(fipsCode, day);
    return {
      fips: fipsCode,
      date: day,
      kind: election.kind,
      name: election.name,
      countySpecial: election.fips !== null,
      registrationDeadline: election.registrationDeadline
        ? electionDay(election.registrationDeadline)
        : null,
      vbmRequestDeadline: election.vbmRequestDeadline
        ? electionDay(election.vbmRequestDeadline)
        : null,
      sourceUrl: election.sourceUrl,
      retrievedAt: election.retrievedAt,
      measuresLoaded: ballot.loaded,
      measures: ballot.measures,
    };
  }

  /**
   * The state's time zone, from its region plugin's config. With none, the
   * zone where a day ends last (UTC-12), so an election stays "next" until
   * its day has ended everywhere rather than vanishing a day early.
   */
  // Not filtered on `enabled`: a state's clock is its clock, whether or not
  // its plugin syncs.
  private async timeZoneOfState(stateFips: string): Promise<string> {
    const plugin = await this.db.regionPlugin.findUnique({
      where: { fipsCode: stateFips },
      select: { config: true },
    });
    const zone = (plugin?.config as { timezone?: unknown } | null)?.timezone;
    return typeof zone === 'string' && isTimeZone(zone)
      ? zone
      : LATEST_TIME_ZONE;
  }

  /**
   * A county's measures on one election day, with whether its measures are
   * in the record at all, by the same rule as getCountyMeasures().
   */
  private async measuresOnDay(
    fipsCode: string,
    day: string,
  ): Promise<{ loaded: boolean; measures: PropositionModel[] }> {
    const scope = await this.measuresScopeFor(fipsCode);
    if (!scope) return { loaded: false, measures: [] };
    const rows = await this.db.proposition.findMany({
      where: {
        regionPluginName: scope.pluginName,
        deletedAt: null,
        electionDate: dayRange(day),
      },
      include: { sourceVersion: { select: SOURCE_VERSION_REF_SELECT } },
    });
    const loaded = rows.length > 0 || (await this.measuresInRecord(scope));
    if (!loaded) return { loaded: false, measures: [] };
    const measures = rows
      .map((r) => mapPropositionRecord(r))
      .sort((x, y) => ballotOrder(x.externalId, y.externalId));
    return { loaded: true, measures };
  }

  // ─── Bills query ──────────────────────────────────────────────────────────────

  async getBills(
    skip: number,
    take: number,
    measureTypeCode?: string,
    sessionYear?: string,
    authorId?: string,
    committeeId?: string,
    coAuthorId?: string,
    lifecycle: BillLifecycle = BillLifecycle.ACTIVE,
    search?: string,
  ): Promise<PaginatedBillsModel> {
    // Search composes with every equality filter, but ordering switches
    // to ts_rank (the SQL lives in RegionSearchService); ids come back
    // ranked and are hydrated below with the list's usual includes.
    if (search?.trim()) {
      return this.searchBills(
        search,
        {
          measureTypeCode,
          sessionYear,
          authorId,
          committeeId,
          coAuthorId,
          lifecycle,
        },
        skip,
        take,
      );
    }

    const where = {
      // ACTIVE → currently moveable only (partial index `bills_is_active_idx`).
      // INACTIVE → chaptered + dead together. ALL → no lifecycle filter.
      // See #747.
      ...lifecycleClause(lifecycle),
      ...(measureTypeCode && { measureTypeCode }),
      ...(sessionYear && { sessionYear }),
      ...(authorId && { authorId }),
      ...(committeeId && {
        committeeReferrals: { some: { legislativeCommitteeId: committeeId } },
      }),
      ...(coAuthorId && {
        coAuthors: { some: { representativeId: coAuthorId } },
      }),
    };

    const [items, total] = await Promise.all([
      this.db.bill.findMany({
        where,
        skip,
        take,
        // nulls last, explicitly: Postgres puts NULLs FIRST on a DESC sort,
        // so undated bills occupied the head of the list and displaced real
        // rows out of any bounded window a caller took. That silently
        // skewed the "recent activity" count on the region stack.
        orderBy: [
          { lastActionDate: { sort: 'desc', nulls: 'last' } },
          { billNumber: 'asc' },
        ],
        include: {
          votes: { orderBy: { voteDate: 'desc' } },
          coAuthors: {
            include: { representative: { select: { id: true, name: true } } },
          },
        },
      }),
      this.db.bill.count({ where }),
    ]);

    return {
      items: items.map((b) => this.mapBillRecord(b)),
      total,
      hasMore: skip + take < total,
    };
  }

  private async searchBills(
    search: string,
    filters: BillSearchFilters,
    skip: number,
    take: number,
  ): Promise<PaginatedBillsModel> {
    const { ids, total } = await this.requireSearchService().searchBillIds(
      search,
      filters,
      skip,
      take,
    );
    const items = await this.hydrateBills(ids);
    return { items, total, hasMore: skip + take < total };
  }

  /** Fetch bills by id with the list includes, preserving ranked order. */
  private async hydrateBills(ids: string[]): Promise<BillModel[]> {
    if (ids.length === 0) return [];
    const records = await this.db.bill.findMany({
      where: { id: { in: ids } },
      include: {
        votes: { orderBy: { voteDate: 'desc' } },
        coAuthors: {
          include: { representative: { select: { id: true, name: true } } },
        },
      },
    });
    const byId = new Map(records.map((r) => [r.id, r]));
    return ids
      .map((id) => byId.get(id))
      .filter((r): r is NonNullable<typeof r> => !!r)
      .map((r) => this.mapBillRecord(r));
  }

  /**
   * Unified search across bills + propositions (#1153). Ranking, snippets
   * and counts come from RegionSearchService; this method hydrates the
   * ranked page into full GraphQL entities, preserving SQL order.
   */
  async searchRegion(
    query: string,
    type: SearchResultType | undefined,
    skip: number,
    take: number,
  ): Promise<PaginatedRegionSearchModel> {
    const { rows, billCount, propositionCount, committeeCount, matched } =
      await this.requireSearchService().searchUnified(query, type, skip, take);

    const idsOf = (kind: UnifiedSearchKind) =>
      rows.filter((r) => r.kind === kind).map((r) => r.id);
    const [bills, propositions, committees] = await Promise.all([
      this.hydrateBills(idsOf('BILL')),
      this.hydratePropositions(idsOf('PROPOSITION')),
      this.legislativeCommittees?.findByIds(idsOf('COMMITTEE')) ?? [],
    ]);
    const byKind = new Map<UnifiedSearchKind, Map<string, RegionSearchResult>>([
      ['BILL', new Map(bills.map((b) => [b.id, b]))],
      ['PROPOSITION', new Map(propositions.map((p) => [p.id, p]))],
      [
        'COMMITTEE',
        new Map(committees.map((c) => [c.id, toCommitteeModel(c)] as const)),
      ],
    ]);

    const items = rows
      .map((row) => this.toSearchItem(row, byKind))
      .filter((item): item is RegionSearchItemModel => item !== null);

    // `total`/`hasMore` describe the FILTERED result set (what the user is
    // paging through); billCount/propositionCount are corpus-wide so the
    // facet chips can advertise the counts you'd get by switching.
    // hasMore is also capped at the deep-paging window, or "Next" would
    // stay enabled past MAX_SEARCH_WINDOW and land on an empty page that
    // reads as "no results" for a query that has thousands (#1154 review).
    const reachable = Math.min(matched, MAX_SEARCH_WINDOW);
    // What we actually looked in — a type filter narrows it to one corpus.
    // Reported so an empty result can distinguish "searched, found nothing"
    // from "never looked there" (#1180).
    const searchedTypes = type
      ? [type]
      : [
          SearchResultType.BILL,
          SearchResultType.PROPOSITION,
          SearchResultType.COMMITTEE,
        ];

    return {
      items,
      total: matched,
      hasMore: skip + take < reachable,
      billCount,
      propositionCount,
      searchedTypes,
      // Generic counts alongside the two named ones, which cannot survive a
      // third corpus. Counts stay corpus-wide, matching billCount above.
      counts: [
        { type: SearchResultType.BILL, count: billCount },
        { type: SearchResultType.PROPOSITION, count: propositionCount },
        { type: SearchResultType.COMMITTEE, count: committeeCount },
      ],
    };
  }

  private toSearchItem(
    row: UnifiedSearchRow,
    byKind: Map<UnifiedSearchKind, Map<string, RegionSearchResult>>,
  ): RegionSearchItemModel | null {
    const result = byKind.get(row.kind)?.get(row.id);
    if (!result) return null;
    // A headline that never highlighted anything is noise, not context:
    // title-only matches with empty source text yield '', and source text
    // without the query lexeme yields an unmarked leading fragment. Only
    // emit snippets that actually contain a highlight.
    const snippet = row.snippet?.includes(SNIPPET_START)
      ? row.snippet
      : undefined;
    return {
      result,
      snippet,
      rank: row.rank,
      jurisdiction: row.jurisdiction,
    };
  }

  async getBill(id: string): Promise<BillModel | null> {
    const bill = await this.db.bill.findUnique({
      where: { id },
      include: {
        votes: { orderBy: { voteDate: 'desc' } },
        coAuthors: {
          include: { representative: { select: { id: true, name: true } } },
        },
      },
    });
    if (!bill) return null;
    return this.mapBillRecord(bill);
  }

  private mapBillRecord(b: {
    id: string;
    externalId: string;
    billNumber: string;
    sessionYear: string;
    measureTypeCode: string;
    title: string;
    subject: string | null;
    status: string | null;
    currentStageId: string | null;
    lastAction: string | null;
    lastActionDate: Date | null;
    fiscalImpact: string | null;
    fullTextUrl: string | null;
    authorId: string | null;
    authorName: string | null;
    sourceUrl: string;
    extractedAt: Date;
    createdAt: Date;
    updatedAt: Date;
    aiSummary: Prisma.JsonValue | null;
    aiSummaryPromptHash: string | null;
    aiSummaryPromptVersion: string | null;
    aiSummaryLlmModel: string | null;
    aiSummaryLlmDigest: string | null;
    aiSummaryGeneratedAt: Date | null;
    aiSummarySourceVersion: string | null;
    statusSource: string | null;
    isDead: boolean;
    isActive: boolean;
    votes: {
      id: string;
      representativeName: string;
      representativeId: string | null;
      chamber: string;
      voteDate: Date;
      position: string;
      motionText: string | null;
      sourceUrl: string;
    }[];
    coAuthors: {
      representativeId: string;
      coAuthorType: string | null;
      representative: { id: string; name: string };
    }[];
  }): BillModel {
    const aiSummary = this.coerceBillAiSummary(b.aiSummary);
    return {
      id: b.id,
      externalId: b.externalId,
      billNumber: b.billNumber,
      sessionYear: b.sessionYear,
      measureTypeCode: b.measureTypeCode,
      title: b.title,
      subject: b.subject ?? undefined,
      status: b.status ?? undefined,
      currentStageId: b.currentStageId ?? undefined,
      lastAction: b.lastAction ?? undefined,
      lastActionDate: b.lastActionDate ?? undefined,
      fiscalImpact: b.fiscalImpact ?? undefined,
      fullTextUrl: b.fullTextUrl ?? undefined,
      authorId: b.authorId ?? undefined,
      authorName: b.authorName ?? undefined,
      sourceUrl: b.sourceUrl,
      extractedAt: b.extractedAt,
      createdAt: b.createdAt,
      updatedAt: b.updatedAt,
      aiSummary,
      aiSummaryProvenance: buildAiProvenance(
        b,
        'aiSummary',
        aiSummary,
        billSummarySource(b),
      ),
      isDead: b.isDead,
      isActive: b.isActive,
      votes: b.votes.map(
        (v): BillVoteModel => ({
          id: v.id,
          representativeName: v.representativeName,
          representativeId: v.representativeId ?? undefined,
          chamber: v.chamber,
          voteDate: v.voteDate,
          position: v.position,
          motionText: v.motionText ?? undefined,
          sourceUrl: v.sourceUrl,
        }),
      ),
      coAuthors: b.coAuthors.map(
        (c): BillCoAuthorModel => ({
          representativeId: c.representativeId,
          name: c.representative.name,
          coAuthorType: c.coAuthorType ?? undefined,
        }),
      ),
    };
  }

  /**
   * Coerce the raw JSONB `ai_summary` from Prisma into the typed GraphQL
   * BillAiSummary shape. Returns undefined when the column is SQL NULL,
   * when the LLM emitted the `{ skip: true }` sentinel, or when any
   * required field is missing from the stored payload. The enrichment
   * worker (#741) is the only writer; defensive null-checking here is
   * for forward-compat with future prompt-template versions that may
   * drop fields, not for protecting against malicious data.
   */
  private coerceBillAiSummary(
    raw: Prisma.JsonValue | null,
  ): BillAiSummaryModel | undefined {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    const obj = raw as Record<string, unknown>;
    if (obj.skip === true) return undefined;

    const plainEnglishSummary = obj.plainEnglishSummary;
    const topics = obj.topics;
    const whoItAffects = obj.whoItAffects;
    const stakeholderImpact = obj.stakeholderImpact;
    const fiscalImpact = obj.fiscalImpact;

    if (
      typeof plainEnglishSummary !== 'string' ||
      !Array.isArray(topics) ||
      !Array.isArray(whoItAffects) ||
      typeof stakeholderImpact !== 'string' ||
      !fiscalImpact ||
      typeof fiscalImpact !== 'object' ||
      Array.isArray(fiscalImpact)
    ) {
      return undefined;
    }

    const fi = fiscalImpact as Record<string, unknown>;
    if (typeof fi.level !== 'string' || typeof fi.summary !== 'string') {
      return undefined;
    }

    return {
      plainEnglishSummary,
      topics: topics.filter((t): t is string => typeof t === 'string'),
      whoItAffects: whoItAffects.filter(
        (w): w is string => typeof w === 'string',
      ),
      fiscalImpact: { level: fi.level, summary: fi.summary },
      stakeholderImpact,
    };
  }

  // ─── Jurisdictions ────────────────────────────────────────────────────────────

  async getJurisdictionsForUser(userId: string): Promise<
    Prisma.UserJurisdictionGetPayload<{
      include: { jurisdiction: { include: { parent: true } } };
    }>[]
  > {
    return this.db.userJurisdiction.findMany({
      // Every map's districts are stored at resolution; the reader sees the
      // ones in effect today, so they move to a new map on its day (#1494).
      where: {
        userId,
        userAddress: { isPrimary: true },
        jurisdiction: inEffectWhere(),
      },
      include: {
        jurisdiction: {
          include: { parent: true },
        },
      },
      orderBy: [
        { jurisdiction: { level: 'asc' } },
        { jurisdiction: { type: 'asc' } },
        { jurisdiction: { name: 'asc' } },
      ],
    });
  }

  // ─── Shared feed helpers ──────────────────────────────────────────────────────

  private windowSince(sinceDays: number): Date {
    const since = new Date();
    since.setDate(since.getDate() - sinceDays);
    return since;
  }

  private async actionCountsByType(
    where: Record<string, unknown>,
  ): Promise<Map<string, number>> {
    const groups = await this.db.legislativeAction.groupBy({
      by: ['actionType'],
      where,
      _count: { _all: true },
    });
    const m = new Map<string, number>();
    for (const g of groups) m.set(g.actionType, g._count._all);
    return m;
  }

  private async distinctActionDates(
    where: Record<string, unknown>,
  ): Promise<number> {
    const rows = await this.db.legislativeAction.findMany({
      where,
      distinct: ['date'],
      select: { date: true },
    });
    return rows.length;
  }

  private buildActionFeedWhere(args: {
    representativeId?: string;
    committeeId?: string;
    billId?: string;
    actionTypes?: string[];
  }): Record<string, unknown> {
    const where: Record<string, unknown> = {};
    if (args.representativeId) where.representativeId = args.representativeId;
    if (args.committeeId) where.committeeId = args.committeeId;
    if (args.billId) where.billId = args.billId;
    if (args.actionTypes?.length) {
      where.actionType = { in: args.actionTypes };
    }
    return where;
  }

  private async paginateLegislativeActions(
    where: Record<string, unknown>,
    skip = 0,
    take = 10,
  ): Promise<LegislativeActionFeedPage> {
    const [rows, total] = await Promise.all([
      this.db.legislativeAction.findMany({
        where,
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
        skip,
        take: take + 1,
        include: { minutes: { select: { externalId: true } } },
      }),
      this.db.legislativeAction.count({ where }),
    ]);

    const hasMore = rows.length > take;
    return {
      items: rows.slice(0, take).map((r) => this.toFeedItem(r)),
      total,
      hasMore,
    };
  }

  private toFeedItem(r: {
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
    minutes: { externalId: string };
  }): LegislativeActionFeedItem {
    return {
      id: r.id,
      externalId: r.externalId,
      body: r.body,
      date: r.date,
      actionType: r.actionType,
      position: r.position,
      text: r.text,
      passageStart: r.passageStart,
      passageEnd: r.passageEnd,
      rawSubject: r.rawSubject,
      representativeId: r.representativeId,
      propositionId: r.propositionId,
      billId: r.billId,
      committeeId: r.committeeId,
      minutesId: r.minutesId,
      minutesExternalId: r.minutes.externalId,
    };
  }
}

// Re-export for backward compat — resolver imports this from region.service
// but it now lives in the query service too. The canonical export remains
// in region.service.ts; this is intentional duplication of the type alias.
export type { RepresentativeRecord };
// Also used by resolver directly — must remain importable from region.service
export type { PropositionModel };
