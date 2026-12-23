import type { DeclarativeRegionConfig } from '@opuspopuli/common';
import { isLikelyValidBio } from '../region.service';
import { THRESHOLDS } from './thresholds';

/**
 * The region quality checks (#1617): one registry, each check a pure
 * function over a region's facts, so the warning a sync logs and the
 * scorecard an operator reads can never disagree (D1).
 *
 * A check judges the data, never the config: a missing photo is a WARN
 * whether or not the county says why. The config only *explains* a
 * finding, through a declared gap or unavailable source (#1600, D4). The
 * rollout gate is "no unexplained FAIL"; a WARN never blocks.
 *
 * Findings carry record ids, never names, emails or addresses (D5).
 */

export type QualityStatus = 'PASS' | 'WARN' | 'FAIL';

export type QualityArea =
  | 'representatives'
  | 'bios'
  | 'meetings'
  | 'propositions'
  | 'boundaries'
  | 'campaign_finance';

export interface QualityFinding {
  checkId: string;
  area: QualityArea;
  status: QualityStatus;
  /** What was measured: a count, a share or a number of days. */
  measured: number | null;
  /** What it was held to. */
  threshold: number | null;
  /** Up to {@link SAMPLE_LIMIT} ids of the records behind a WARN or FAIL. */
  sampleIds: string[];
  /**
   * The declaration that accounts for a WARN or FAIL, as
   * `<dataType>:<gap field>` or `<dataType>:unavailable`; null when none
   * does, and always null on a PASS.
   */
  explainedBy: string | null;
}

/** The most record ids a finding carries. */
export const SAMPLE_LIMIT = 10;

// ─── Facts: what the checks read, gathered once per region ──────────────

export interface MemberFacts {
  id: string;
  district: string | null;
  hasPhoto: boolean;
  /** Any of email, phone or website. */
  hasContact: boolean;
  bio: string | null;
  bioSource: string | null;
}

/** One supervisorial district on the county's map. */
export interface DistrictFacts {
  id: string;
  /** The district's number or name, as the boundary layer keys it. */
  district: string;
  hasShape: boolean;
}

export interface MeetingFacts {
  total: number;
  /** The latest meeting on or before now. */
  lastPastAt: Date | null;
  /** The earliest meeting after now. */
  nextAt: Date | null;
  /** Meetings in the agenda window, and how many of them have an agenda. */
  recentTotal: number;
  recentWithAgenda: number;
  /** The total the previous sync left, where one is known. */
  previousTotal: number | null;
}

export interface MeasureFacts {
  id: string;
  textLength: number;
  hasElectionDate: boolean;
  analysed: boolean;
  analysisFailed: boolean;
}

/** One configured boundary layer, and how many of its rows have a shape. */
export interface BoundaryLayerFacts {
  /** The layer's key: its type and fips prefix, e.g. `COUNTY_SUPERVISOR_DISTRICT:sup-06081-`. */
  layer: string;
  withShape: number;
}

/** What a region's config declares it cannot read (#1600). */
export interface Declarations {
  /** `<dataType>:<field>` for every declared gap. */
  gaps: ReadonlySet<string>;
  /** Data types whose every source is declared unavailable. */
  unavailable: ReadonlySet<string>;
}

export interface RegionQualityFacts {
  regionId: string;
  now: Date;
  /** A county (a region with a parent), held to the county bar. */
  isCounty: boolean;
  /** Data types with at least one source the syncs may read. */
  readable: ReadonlySet<string>;
  declarations: Declarations;
  members: MemberFacts[];
  /**
   * The county's supervisorial districts, from its own boundary layer;
   * null where the region has no such layer (the state, or a county
   * without a district map).
   */
  districts: DistrictFacts[] | null;
  meetings: MeetingFacts;
  measures: MeasureFacts[];
  boundaryLayers: BoundaryLayerFacts[];
  /** Items the latest successful campaign finance read returned. */
  financeItems: number;
  /** The region's bio noise patterns, as the sync applies them. */
  bioNoisePatterns?: RegExp[];
}

/** A region's gaps and unavailable sources, from its config. */
export function declarationsOf(config: unknown): Declarations {
  const sources = (config as DeclarativeRegionConfig | null)?.dataSources ?? [];
  const gaps = new Set<string>();
  const byType = new Map<string, boolean[]>();
  for (const source of sources) {
    for (const gap of source.gaps ?? []) {
      gaps.add(`${source.dataType}:${gap.field}`);
    }
    const seen = byType.get(source.dataType) ?? [];
    byType.set(source.dataType, [...seen, Boolean(source.unavailable)]);
  }
  const unavailable = new Set(
    [...byType]
      .filter(([, flags]) => flags.every(Boolean))
      .map(([dataType]) => dataType),
  );
  return { gaps, unavailable };
}

// ─── Bios ─────────────────────────────────────────────────────────────────

/** An HTML tag or the start of a JSON object: markup, not prose. */
const MARKUP = /<\/?[a-z][^>]*>|\{\s*"[^"]+"\s*:/i;

/**
 * The share of a text's words that sit in runs longer than
 * `bioRunWords` without a sentence end. Prose ends sentences; a page dump
 * (#1612) is nearly all one run. A paragraph break ends a run too: a
 * heading kept on its own line is not run into the sentence after it.
 */
export function longRunShare(text: string): number {
  const runs = text
    .split(/[.!?;](?:\s|$)|\n\s*\n/)
    .map((s) => s.trim().split(/\s+/).filter(Boolean).length);
  const words = runs.reduce((a, n) => a + n, 0);
  if (words === 0) return 1;
  const long = runs
    .filter((n) => n > THRESHOLDS.bioRunWords.value)
    .reduce((a, n) => a + n, 0);
  return long / words;
}

/**
 * A biography read from a source, not generated, that is prose: it passes
 * the sync's junk check, carries no markup, and is not mostly one
 * unpunctuated run. Length is not the test: the state's real Senate bios
 * run 168–375 characters.
 */
export function isRealBio(
  bio: string | null,
  bioSource: string | null,
  noisePatterns?: RegExp[],
): boolean {
  if (bioSource !== 'scraped' || !bio) return false;
  if (!isLikelyValidBio(bio, noisePatterns)) return false;
  if (MARKUP.test(bio)) return false;
  return longRunShare(bio) <= THRESHOLDS.bioRunShare.value;
}

// ─── The registry ────────────────────────────────────────────────────────

/** A finding before it is explained. */
type Measured = Pick<
  QualityFinding,
  'status' | 'measured' | 'threshold' | 'sampleIds'
>;

/**
 * What can account for a check's WARN or FAIL: the data type's sources all
 * declared unavailable, or (with `fields`) every one of those gaps
 * declared on it.
 */
interface Explainer {
  dataType: string;
  fields?: readonly string[];
}

interface QualityCheck {
  id: string;
  area: QualityArea;
  explainers: readonly Explainer[];
  /** Zero findings when the check does not apply to the region. */
  run: (facts: RegionQualityFacts) => Measured[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

function sample(ids: readonly string[]): string[] {
  return ids.slice(0, SAMPLE_LIMIT);
}

function result(
  failing: boolean,
  failStatus: Exclude<QualityStatus, 'PASS'>,
  measured: number | null,
  threshold: number | null,
  ids: readonly string[] = [],
): Measured {
  return {
    status: failing ? failStatus : 'PASS',
    measured,
    threshold,
    sampleIds: failing ? sample(ids) : [],
  };
}

/** A district key reduced to compare across sources: "District 05" → "5". */
export function districtKey(value: string | null): string | null {
  const text = (value ?? '').trim();
  if (text === '') return null;
  const digits = /(\d+)/.exec(text);
  return digits ? String(Number(digits[1])) : text.toLowerCase();
}

/**
 * Members against seats: the county map's districts, or at least one.
 *
 * Seats are the districts with a shape (D3), and members are counted the
 * same way, on those seats only: a district with no shape is
 * district-shapes' finding, explained by a districtBoundaries gap, and
 * must not fail this check too where no gap can explain it.
 */
function checkMembers(facts: RegionQualityFacts): Measured[] {
  if (!facts.districts) {
    const members = facts.members.length;
    if (!facts.isCounty && !facts.readable.has('representatives')) return [];
    return [result(members === 0, 'FAIL', members, 1)];
  }
  const shaped = facts.districts.filter((d) => d.hasShape);
  if (shaped.length === 0) return []; // boundaries.loaded reports an empty map
  const seatKeys = new Set(shaped.map((d) => districtKey(d.district)));
  const onSeats = facts.members.filter((m) =>
    seatKeys.has(districtKey(m.district)),
  );
  const seated = new Set(onSeats.map((m) => districtKey(m.district)));
  const empty = shaped
    .filter((d) => !seated.has(districtKey(d.district)))
    .map((d) => d.id);
  return [
    result(
      onSeats.length !== shaped.length,
      'FAIL',
      onSeats.length,
      shaped.length,
      empty,
    ),
  ];
}

/** Every member holds a district the county's map has (#1611, #1136). */
function checkMemberDistricts(facts: RegionQualityFacts): Measured[] {
  if (!facts.isCounty || facts.members.length === 0) return [];
  // A map that loaded nothing is boundaries.loaded's finding, not every
  // member's: judge districts against the map only when it has some.
  const mapped = facts.districts?.length
    ? new Set(facts.districts.map((d) => districtKey(d.district)))
    : null;
  const off = facts.members
    .filter((m) => {
      const key = districtKey(m.district);
      return key === null || (mapped !== null && !mapped.has(key));
    })
    .map((m) => m.id);
  return [result(off.length > 0, 'FAIL', off.length, 0, off)];
}

/** Every district on the county's map has a shape to draw (#1607). */
function checkDistrictShapes(facts: RegionQualityFacts): Measured[] {
  if (!facts.districts || facts.districts.length === 0) return [];
  const bare = facts.districts.filter((d) => !d.hasShape).map((d) => d.id);
  return [result(bare.length > 0, 'FAIL', bare.length, 0, bare)];
}

function share(part: number, whole: number): number {
  return whole === 0 ? 1 : part / whole;
}

function checkPhotos(facts: RegionQualityFacts): Measured[] {
  if (facts.members.length === 0) return [];
  const without = facts.members.filter((m) => !m.hasPhoto).map((m) => m.id);
  const ratio = share(
    facts.members.length - without.length,
    facts.members.length,
  );
  const bar = THRESHOLDS.photoShare.value;
  return [result(ratio < bar, 'WARN', ratio, bar, without)];
}

/** Some way to reach a member: a whole board without any is a miss (#1605). */
function checkContact(facts: RegionQualityFacts): Measured[] {
  if (facts.members.length === 0) return [];
  const reachable = facts.members.filter((m) => m.hasContact).length;
  const ids = facts.members.map((m) => m.id);
  return [result(reachable === 0, 'WARN', reachable, 1, ids)];
}

/** A real biography for every member, or a declared bio gap (D7). */
function checkBios(facts: RegionQualityFacts): Measured[] {
  if (facts.members.length === 0) return [];
  const without = facts.members
    .filter((m) => !isRealBio(m.bio, m.bioSource, facts.bioNoisePatterns))
    .map((m) => m.id);
  const real = facts.members.length - without.length;
  return [
    result(without.length > 0, 'WARN', real, facts.members.length, without),
  ];
}

function holdsMeetings(facts: RegionQualityFacts): boolean {
  return facts.isCounty || facts.readable.has('meetings');
}

function daysBetween(from: Date, to: Date): number {
  return Math.floor((to.getTime() - from.getTime()) / DAY_MS);
}

function checkMeetingRecency(facts: RegionQualityFacts): Measured[] {
  if (!holdsMeetings(facts)) return [];
  const { lastPastAt } = facts.meetings;
  const bar = THRESHOLDS.meetingRecencyDays.value;
  const days = lastPastAt ? daysBetween(lastPastAt, facts.now) : null;
  return [result(days === null || days > bar, 'FAIL', days, bar)];
}

function checkMeetingCount(facts: RegionQualityFacts): Measured[] {
  const { total, previousTotal } = facts.meetings;
  if (!holdsMeetings(facts) || previousTotal === null || previousTotal === 0) {
    return [];
  }
  const kept = total / previousTotal;
  const floor = 1 - THRESHOLDS.meetingCountDrop.value;
  return [result(kept < floor, 'FAIL', kept, floor)];
}

function checkAgendas(facts: RegionQualityFacts): Measured[] {
  const { recentTotal, recentWithAgenda } = facts.meetings;
  if (!holdsMeetings(facts) || recentTotal === 0) return [];
  const ratio = recentWithAgenda / recentTotal;
  const bar = THRESHOLDS.agendaShare.value;
  return [result(ratio < bar, 'WARN', ratio, bar)];
}

/**
 * Nothing posted ahead, and no meeting for longer than a board's normal gap:
 * the next one should be up by now. Measured as days since the last meeting;
 * a meeting posted ahead passes whatever its date.
 */
function checkUpcoming(facts: RegionQualityFacts): Measured[] {
  if (!holdsMeetings(facts)) return [];
  const { nextAt, lastPastAt } = facts.meetings;
  const bar = THRESHOLDS.upcomingGraceDays.value;
  if (nextAt) return [result(false, 'WARN', 0, bar)];
  const since = lastPastAt ? daysBetween(lastPastAt, facts.now) : null;
  return [result(since === null || since > bar, 'WARN', since, bar)];
}

function holdsMeasures(facts: RegionQualityFacts): boolean {
  return facts.readable.has('propositions');
}

function checkElectionDates(facts: RegionQualityFacts): Measured[] {
  if (!holdsMeasures(facts) || facts.measures.length === 0) return [];
  const undated = facts.measures
    .filter((m) => !m.hasElectionDate)
    .map((m) => m.id);
  return [result(undated.length > 0, 'FAIL', undated.length, 0, undated)];
}

function checkMeasureText(facts: RegionQualityFacts): Measured[] {
  if (!holdsMeasures(facts) || facts.measures.length === 0) return [];
  const min = THRESHOLDS.measureTextMin.value;
  const short = facts.measures
    .filter((m) => m.textLength < min)
    .map((m) => m.id);
  return [result(short.length > 0, 'FAIL', short.length, 0, short)];
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** A measure read only in part is a fraction of its siblings (#1615). */
function checkPartialText(facts: RegionQualityFacts): Measured[] {
  const { measures } = facts;
  if (!holdsMeasures(facts)) return [];
  if (measures.length < THRESHOLDS.measureMedianMinCount.value) return [];
  const floor =
    median(measures.map((m) => m.textLength)) *
    THRESHOLDS.measureTextMedianShare.value;
  const partial = measures
    .filter(
      (m) =>
        m.textLength >= THRESHOLDS.measureTextMin.value && m.textLength < floor,
    )
    .map((m) => m.id);
  return [
    result(
      partial.length > 0,
      'WARN',
      partial.length,
      Math.round(floor),
      partial,
    ),
  ];
}

function checkAnalysis(facts: RegionQualityFacts): Measured[] {
  if (!holdsMeasures(facts) || facts.measures.length === 0) return [];
  const missing = facts.measures
    .filter((m) => !m.analysed || m.analysisFailed)
    .map((m) => m.id);
  return [result(missing.length > 0, 'WARN', missing.length, 0, missing)];
}

/** Every configured boundary layer loaded shapes (#1607). */
function checkBoundaryLayers(facts: RegionQualityFacts): Measured[] {
  if (facts.boundaryLayers.length === 0) return [];
  const empty = facts.boundaryLayers
    .filter((l) => l.withShape === 0)
    .map((l) => l.layer);
  return [result(empty.length > 0, 'FAIL', empty.length, 0, empty)];
}

/** A county has a supervisorial district map, or says why not. */
function checkDistrictMap(facts: RegionQualityFacts): Measured[] {
  if (!facts.isCounty) return [];
  return [result(facts.districts === null, 'FAIL', null, null)];
}

function checkFinance(facts: RegionQualityFacts): Measured[] {
  if (!facts.isCounty && !facts.readable.has('campaign_finance')) return [];
  return [result(facts.financeItems === 0, 'WARN', facts.financeItems, 1)];
}

const REPS: Explainer = { dataType: 'representatives' };
const MEETINGS: Explainer = { dataType: 'meetings' };
const MEASURES: Explainer = { dataType: 'propositions' };
const DISTRICT_MAP: Explainer = {
  dataType: 'representatives',
  fields: ['districtBoundaries'],
};

/** The checks, in the order a scorecard lists them. */
export const QUALITY_CHECKS: readonly QualityCheck[] = [
  {
    id: 'representatives.members',
    area: 'representatives',
    explainers: [REPS],
    run: checkMembers,
  },
  {
    id: 'representatives.districts',
    area: 'representatives',
    explainers: [REPS, DISTRICT_MAP],
    run: checkMemberDistricts,
  },
  {
    id: 'representatives.photos',
    area: 'representatives',
    explainers: [REPS, { dataType: 'representatives', fields: ['photos'] }],
    run: checkPhotos,
  },
  {
    id: 'representatives.contact',
    area: 'representatives',
    explainers: [
      REPS,
      { dataType: 'representatives', fields: ['email', 'phone', 'website'] },
    ],
    run: checkContact,
  },
  {
    id: 'bios.real',
    area: 'bios',
    explainers: [REPS, { dataType: 'representatives', fields: ['bio'] }],
    run: checkBios,
  },
  {
    id: 'meetings.recent',
    area: 'meetings',
    explainers: [MEETINGS],
    run: checkMeetingRecency,
  },
  {
    id: 'meetings.count',
    area: 'meetings',
    explainers: [MEETINGS],
    run: checkMeetingCount,
  },
  {
    id: 'meetings.agendas',
    area: 'meetings',
    explainers: [MEETINGS, { dataType: 'meetings', fields: ['agendas'] }],
    run: checkAgendas,
  },
  {
    id: 'meetings.upcoming',
    area: 'meetings',
    explainers: [
      MEETINGS,
      { dataType: 'meetings', fields: ['upcomingMeetings'] },
    ],
    run: checkUpcoming,
  },
  {
    id: 'propositions.election-date',
    area: 'propositions',
    // A proposed initiative has no election until it qualifies, and the
    // data cannot yet tell it from a qualified measure (#1040), so a region
    // that lists them declares the gap.
    explainers: [
      MEASURES,
      { dataType: 'propositions', fields: ['electionDate'] },
    ],
    run: checkElectionDates,
  },
  {
    id: 'propositions.text',
    area: 'propositions',
    explainers: [MEASURES],
    run: checkMeasureText,
  },
  {
    id: 'propositions.text-partial',
    area: 'propositions',
    explainers: [MEASURES],
    run: checkPartialText,
  },
  {
    id: 'propositions.analysis',
    area: 'propositions',
    explainers: [MEASURES],
    run: checkAnalysis,
  },
  {
    id: 'boundaries.district-map',
    area: 'boundaries',
    explainers: [DISTRICT_MAP],
    run: checkDistrictMap,
  },
  {
    id: 'boundaries.district-shapes',
    area: 'boundaries',
    explainers: [DISTRICT_MAP],
    run: checkDistrictShapes,
  },
  {
    id: 'boundaries.loaded',
    area: 'boundaries',
    explainers: [],
    run: checkBoundaryLayers,
  },
  {
    id: 'campaign_finance.data',
    area: 'campaign_finance',
    explainers: [{ dataType: 'campaign_finance' }],
    run: checkFinance,
  },
];

function explain(
  explainers: readonly Explainer[],
  declarations: Declarations,
): string | null {
  for (const { dataType, fields } of explainers) {
    if (!fields) {
      if (declarations.unavailable.has(dataType))
        return `${dataType}:unavailable`;
      continue;
    }
    if (fields.every((f) => declarations.gaps.has(`${dataType}:${f}`))) {
      return `${dataType}:${fields.join('+')}`;
    }
  }
  return null;
}

/** Every check that applies to the region, explained against its config. */
export function runQualityChecks(facts: RegionQualityFacts): QualityFinding[] {
  return QUALITY_CHECKS.flatMap((check) =>
    check.run(facts).map((m) => ({
      ...m,
      checkId: check.id,
      area: check.area,
      explainedBy:
        m.status === 'PASS'
          ? null
          : explain(check.explainers, facts.declarations),
    })),
  );
}

/** A finding the rollout gate stops on (D4). */
export function isUnexplainedFail(finding: QualityFinding): boolean {
  return finding.status === 'FAIL' && finding.explainedBy === null;
}
