import {
  QUALITY_CHECKS,
  declarationsOf,
  districtKey,
  isRealBio,
  isUnexplainedFail,
  longRunShare,
  runQualityChecks,
  SAMPLE_LIMIT,
  type MemberFacts,
  type QualityFinding,
  type RegionQualityFacts,
} from './checks';

/**
 * The region quality checks (#1617). A healthy county passes every check;
 * each case below breaks one thing and expects exactly that check to say
 * so, and no other.
 */

const NOW = new Date('2026-12-20T12:00:00Z');

const DAY_MS = 24 * 60 * 60 * 1000;

function daysFromNow(days: number): Date {
  return new Date(NOW.getTime() + days * DAY_MS);
}

/** A real biography: prose, read from a source. */
const REAL_BIO =
  'Supervisor Ann Lee was elected to the Board of Supervisors in 2022. ' +
  'She served eight years on the city council, two as mayor, and before ' +
  'that taught in the county’s public schools. She chairs the budget ' +
  'committee and represents the board on the regional transit authority.';

function member(
  district: string,
  overrides: Partial<MemberFacts> = {},
): MemberFacts {
  return {
    id: `rep-${district}`,
    district,
    hasPhoto: true,
    hasContact: true,
    bio: REAL_BIO,
    bioSource: 'scraped',
    ...overrides,
  };
}

const SEATS = ['1', '2', '3', '4', '5'];

function healthyCounty(
  overrides: Partial<RegionQualityFacts> = {},
): RegionQualityFacts {
  return {
    regionId: 'county-a',
    now: NOW,
    isCounty: true,
    readable: new Set([
      'meetings',
      'representatives',
      'propositions',
      'campaign_finance',
    ]),
    declarations: { gaps: new Set(), unavailable: new Set() },
    members: SEATS.map((d) => member(d)),
    districts: SEATS.map((d) => ({
      id: `district-${d}`,
      district: d,
      hasShape: true,
    })),
    meetings: {
      total: 500,
      lastPastAt: daysFromNow(-5),
      nextAt: daysFromNow(10),
      recentTotal: 40,
      recentWithAgenda: 40,
      previousTotal: 495,
    },
    measures: ['a', 'b', 'c', 'd'].map((m) => ({
      id: `measure-${m}`,
      textLength: 30_000,
      hasElectionDate: true,
      analysed: true,
      analysisFailed: false,
    })),
    boundaryLayers: [
      { layer: 'COUNTY_SUPERVISOR_DISTRICT:sup-00001-', withShape: 5 },
    ],
    financeItems: 120,
    ...overrides,
  };
}

function findings(facts: RegionQualityFacts): QualityFinding[] {
  return runQualityChecks(facts);
}

function notPassing(facts: RegionQualityFacts): QualityFinding[] {
  return findings(facts).filter((f) => f.status !== 'PASS');
}

function only(facts: RegionQualityFacts): QualityFinding {
  const flagged = notPassing(facts);
  expect(flagged.map((f) => f.checkId)).toHaveLength(1);
  return flagged[0];
}

describe('runQualityChecks', () => {
  it('passes a healthy county on every check', () => {
    const all = findings(healthyCounty());

    expect(all.map((f) => f.checkId)).toEqual(QUALITY_CHECKS.map((c) => c.id));
    expect(all.every((f) => f.status === 'PASS')).toBe(true);
    expect(all.every((f) => f.sampleIds.length === 0)).toBe(true);
    expect(all.every((f) => f.explainedBy === null)).toBe(true);
  });

  describe('representatives', () => {
    it('fails a board with a seat empty, naming the district', () => {
      const facts = healthyCounty();
      facts.members = facts.members.filter((m) => m.district !== '4');

      expect(only(facts)).toMatchObject({
        checkId: 'representatives.members',
        status: 'FAIL',
        measured: 4,
        threshold: 5,
        sampleIds: ['district-4'],
      });
    });

    it('fails a board with more members than seats', () => {
      const facts = healthyCounty();
      facts.members.push(member('5', { id: 'rep-5b' }));

      expect(only(facts)).toMatchObject({
        checkId: 'representatives.members',
        measured: 6,
        threshold: 5,
      });
    });

    it('fails a member with no district', () => {
      const facts = healthyCounty();
      facts.members.push(member('', { id: 'rep-none', district: null }));
      facts.districts!.push({
        id: 'district-6',
        district: '6',
        hasShape: true,
      });

      const flagged = notPassing(facts);
      expect(
        flagged.find((f) => f.checkId === 'representatives.districts'),
      ).toMatchObject({ status: 'FAIL', sampleIds: ['rep-none'] });
    });

    it('fails a member whose district is not on the map', () => {
      const facts = healthyCounty();
      facts.members[4] = member('7');

      const flagged = notPassing(facts);
      expect(
        flagged.find((f) => f.checkId === 'representatives.districts'),
      ).toMatchObject({ status: 'FAIL', sampleIds: ['rep-7'] });
    });

    it('matches districts however a source writes them', () => {
      const facts = healthyCounty();
      facts.members = facts.members.map((m) =>
        member(m.district!, { district: `District 0${m.district}` }),
      );

      expect(notPassing(facts)).toEqual([]);
    });

    it('warns when fewer than 80% of members have a photo', () => {
      const facts = healthyCounty();
      facts.members[0].hasPhoto = false;
      facts.members[1].hasPhoto = false;

      expect(only(facts)).toMatchObject({
        checkId: 'representatives.photos',
        status: 'WARN',
        measured: 0.6,
        threshold: 0.8,
        sampleIds: ['rep-1', 'rep-2'],
      });
    });

    it('passes one missing photo of five', () => {
      const facts = healthyCounty();
      facts.members[0].hasPhoto = false;

      expect(notPassing(facts)).toEqual([]);
    });

    it('warns when no member can be reached', () => {
      const facts = healthyCounty();
      facts.members.forEach((m) => (m.hasContact = false));

      expect(only(facts)).toMatchObject({
        checkId: 'representatives.contact',
        status: 'WARN',
        measured: 0,
      });
    });

    it('fails the state with no legislators, without a district map', () => {
      const facts = healthyCounty({
        isCounty: false,
        districts: null,
        members: [],
        boundaryLayers: [],
      });

      expect(
        findings(facts).find((f) => f.checkId === 'representatives.members'),
      ).toMatchObject({ status: 'FAIL', measured: 0, threshold: 1 });
    });
  });

  describe('bios', () => {
    it('warns for each member without a real biography', () => {
      const facts = healthyCounty();
      facts.members[2] = member('3', {
        bio: 'Ann Lee represents District 3 on the Board of Supervisors.',
        bioSource: 'ai-generated',
      });
      facts.members[3] = member('4', { bio: null, bioSource: null });

      expect(only(facts)).toMatchObject({
        checkId: 'bios.real',
        status: 'WARN',
        measured: 3,
        threshold: 5,
        sampleIds: ['rep-3', 'rep-4'],
      });
    });
  });

  describe('meetings', () => {
    it('fails when no meeting was held in 60 days', () => {
      const facts = healthyCounty();
      facts.meetings.lastPastAt = daysFromNow(-61);

      expect(only(facts)).toMatchObject({
        checkId: 'meetings.recent',
        status: 'FAIL',
        measured: 61,
        threshold: 60,
      });
    });

    it('fails a county with no meetings at all', () => {
      const facts = healthyCounty();
      facts.meetings = {
        total: 0,
        lastPastAt: null,
        nextAt: null,
        recentTotal: 0,
        recentWithAgenda: 0,
        previousTotal: null,
      };

      expect(notPassing(facts).map((f) => [f.checkId, f.status])).toEqual([
        ['meetings.recent', 'FAIL'],
        ['meetings.upcoming', 'WARN'],
      ]);
    });

    it('fails a sync that lost more than half the meetings', () => {
      const facts = healthyCounty();
      facts.meetings.total = 200;

      expect(only(facts)).toMatchObject({
        checkId: 'meetings.count',
        status: 'FAIL',
        threshold: 0.5,
      });
    });

    it('skips the drop check with no previous total', () => {
      const facts = healthyCounty();
      facts.meetings.previousTotal = null;

      expect(findings(facts).some((f) => f.checkId === 'meetings.count')).toBe(
        false,
      );
    });

    it('warns when fewer than 80% of the last year’s meetings have an agenda', () => {
      const facts = healthyCounty();
      facts.meetings.recentWithAgenda = 30;

      expect(only(facts)).toMatchObject({
        checkId: 'meetings.agendas',
        status: 'WARN',
        measured: 0.75,
      });
    });

    it('passes a meeting posted ahead, however far', () => {
      const facts = healthyCounty();
      facts.meetings.nextAt = daysFromNow(45);

      expect(notPassing(facts)).toEqual([]);
    });

    it('passes nothing posted ahead between meetings (backtest, 2026-12-21)', () => {
      const facts = healthyCounty();
      facts.meetings.nextAt = null;
      facts.meetings.lastPastAt = daysFromNow(-14);

      expect(notPassing(facts)).toEqual([]);
    });

    it('warns when nothing is posted ahead past the longest normal gap', () => {
      const facts = healthyCounty();
      facts.meetings.nextAt = null;
      facts.meetings.lastPastAt = daysFromNow(-50);

      expect(only(facts)).toMatchObject({
        checkId: 'meetings.upcoming',
        status: 'WARN',
        measured: 50,
        threshold: 42,
      });
    });
  });

  describe('propositions', () => {
    it('fails a measure with no election date', () => {
      const facts = healthyCounty();
      facts.measures[1].hasElectionDate = false;

      expect(only(facts)).toMatchObject({
        checkId: 'propositions.election-date',
        status: 'FAIL',
        sampleIds: ['measure-b'],
      });
    });

    it('takes a declared election-date gap as the explanation (#1040)', () => {
      const facts = healthyCounty();
      facts.measures[1].hasElectionDate = false;
      facts.declarations = {
        ...facts.declarations,
        gaps: new Set(['propositions:electionDate']),
      };

      expect(only(facts)).toMatchObject({
        checkId: 'propositions.election-date',
        status: 'FAIL',
        explainedBy: 'propositions:electionDate',
      });
    });

    it('fails a measure with under 500 characters of text', () => {
      const facts = healthyCounty();
      facts.measures[2].textLength = 499;

      expect(only(facts)).toMatchObject({
        checkId: 'propositions.text',
        status: 'FAIL',
        sampleIds: ['measure-c'],
      });
    });

    it('warns for a measure under a quarter of its siblings’ median', () => {
      const facts = healthyCounty();
      facts.measures[3].textLength = 7_000;

      expect(only(facts)).toMatchObject({
        checkId: 'propositions.text-partial',
        status: 'WARN',
        threshold: 7_500,
        sampleIds: ['measure-d'],
      });
    });

    it('takes no median over fewer than three measures', () => {
      const facts = healthyCounty();
      facts.measures = facts.measures.slice(0, 2);
      facts.measures[1].textLength = 1_000;

      expect(notPassing(facts)).toEqual([]);
    });

    it('warns for a measure not analysed, or whose analysis failed', () => {
      const facts = healthyCounty();
      facts.measures[0].analysed = false;
      facts.measures[1].analysisFailed = true;

      expect(only(facts)).toMatchObject({
        checkId: 'propositions.analysis',
        status: 'WARN',
        measured: 2,
        sampleIds: ['measure-a', 'measure-b'],
      });
    });

    it('does not check measures for a region with no readable source', () => {
      const facts = healthyCounty();
      facts.readable = new Set(['meetings', 'representatives']);
      facts.measures = [];

      expect(findings(facts).some((f) => f.area === 'propositions')).toBe(
        false,
      );
    });
  });

  describe('boundaries', () => {
    it('fails a configured layer that loaded no shapes', () => {
      const facts = healthyCounty();
      facts.boundaryLayers.push({ layer: 'CITY', withShape: 0 });

      expect(only(facts)).toMatchObject({
        checkId: 'boundaries.loaded',
        status: 'FAIL',
        sampleIds: ['CITY'],
      });
    });

    it('fails a district on the map with no shape', () => {
      const facts = healthyCounty();
      facts.districts!.push({
        id: 'district-6',
        district: '6',
        hasShape: false,
      });

      expect(
        notPassing(facts).find(
          (f) => f.checkId === 'boundaries.district-shapes',
        ),
      ).toMatchObject({ status: 'FAIL', sampleIds: ['district-6'] });
    });

    it('fails a county with no district map', () => {
      const facts = healthyCounty({ districts: null, boundaryLayers: [] });

      expect(only(facts)).toMatchObject({
        checkId: 'boundaries.district-map',
        status: 'FAIL',
      });
    });
  });

  describe('campaign finance', () => {
    it('warns when no finance data was read', () => {
      expect(only(healthyCounty({ financeItems: 0 }))).toMatchObject({
        checkId: 'campaign_finance.data',
        status: 'WARN',
      });
    });
  });

  it('carries at most ten record ids', () => {
    const facts = healthyCounty();
    facts.measures = Array.from({ length: 12 }, (_, i) => ({
      id: `measure-${i}`,
      textLength: 30_000,
      hasElectionDate: false,
      analysed: true,
      analysisFailed: false,
    }));

    expect(only(facts).sampleIds).toHaveLength(SAMPLE_LIMIT);
  });
});

describe('explanations (D4)', () => {
  const gaps = (...keys: string[]) => ({
    gaps: new Set(keys),
    unavailable: new Set<string>(),
  });

  it('explains a missing district map by a declared districtBoundaries gap', () => {
    const facts = healthyCounty({
      districts: null,
      boundaryLayers: [],
      declarations: gaps('representatives:districtBoundaries'),
    });

    const finding = only(facts);
    expect(finding.explainedBy).toBe('representatives:districtBoundaries');
    expect(isUnexplainedFail(finding)).toBe(false);
  });

  it('explains a held district with no shape once, by its districtBoundaries gap', () => {
    const facts = healthyCounty({
      declarations: gaps('representatives:districtBoundaries'),
    });
    facts.districts![4].hasShape = false;

    const finding = only(facts);
    expect(finding).toMatchObject({
      checkId: 'boundaries.district-shapes',
      explainedBy: 'representatives:districtBoundaries',
    });
    expect(isUnexplainedFail(finding)).toBe(false);
  });

  it('explains missing photos by a declared photos gap', () => {
    const facts = healthyCounty({
      declarations: gaps('representatives:photos'),
    });
    facts.members.forEach((m) => (m.hasPhoto = false));

    expect(only(facts).explainedBy).toBe('representatives:photos');
  });

  it('explains no contact only when every contact field is declared', () => {
    const partly = healthyCounty({
      declarations: gaps('representatives:phone'),
    });
    partly.members.forEach((m) => (m.hasContact = false));
    const fully = healthyCounty({
      declarations: gaps(
        'representatives:email',
        'representatives:phone',
        'representatives:website',
      ),
    });
    fully.members.forEach((m) => (m.hasContact = false));

    expect(only(partly).explainedBy).toBeNull();
    expect(only(fully).explainedBy).toBe('representatives:email+phone+website');
  });

  it('explains no finance data by an unavailable source', () => {
    const facts = healthyCounty({
      financeItems: 0,
      readable: new Set(['meetings', 'representatives', 'propositions']),
      declarations: {
        gaps: new Set(),
        unavailable: new Set(['campaign_finance']),
      },
    });

    expect(only(facts).explainedBy).toBe('campaign_finance:unavailable');
  });

  it('leaves a FAIL with nothing declared unexplained', () => {
    const facts = healthyCounty();
    facts.meetings.lastPastAt = daysFromNow(-90);

    expect(isUnexplainedFail(only(facts))).toBe(true);
  });

  it('never explains a PASS, whatever is declared', () => {
    const facts = healthyCounty({
      declarations: gaps('representatives:photos'),
    });

    expect(findings(facts).every((f) => f.explainedBy === null)).toBe(true);
  });
});

describe('declarationsOf', () => {
  it('collects gaps by data type, and types whose every source is unavailable', () => {
    const declared = declarationsOf({
      dataSources: [
        { dataType: 'representatives', gaps: [{ field: 'photos' }] },
        { dataType: 'propositions', unavailable: { reason: 'browser-check' } },
        { dataType: 'campaign_finance', unavailable: { reason: 'not-found' } },
        { dataType: 'campaign_finance' },
      ],
    });

    expect([...declared.gaps]).toEqual(['representatives:photos']);
    expect([...declared.unavailable]).toEqual(['propositions']);
  });

  it('reads nothing from a missing config', () => {
    const declared = declarationsOf(null);

    expect(declared.gaps.size + declared.unavailable.size).toBe(0);
  });
});

describe('isRealBio', () => {
  it('accepts a scraped biography in prose', () => {
    expect(isRealBio(REAL_BIO, 'scraped')).toBe(true);
  });

  it('accepts a short real biography: length is not the test', () => {
    const senate =
      'Elected to represent the 25th Senate District in November 2024, ' +
      'Senator Pérez was born and raised in Alhambra, where her family has ' +
      'lived for over 50 years.';

    expect(isRealBio(senate, 'scraped')).toBe(true);
  });

  it('accepts a biography holding one long list of committees', () => {
    const committees = Array.from(
      { length: 40 },
      (_, i) => `Committee ${i}`,
    ).join(' ');
    const bio = `${REAL_BIO} ${REAL_BIO} She serves on: ${committees}.`;

    expect(longRunShare(bio)).toBeGreaterThan(0);
    expect(isRealBio(bio, 'scraped')).toBe(true);
  });

  it('ends a run at a paragraph break, so a kept heading is not run on', () => {
    const heading = Array.from({ length: 30 }, () => 'Word').join(' ');
    expect(longRunShare(`${heading}\n\n${REAL_BIO}`)).toBe(
      longRunShare(`${heading}.\n\n${REAL_BIO}`),
    );
  });

  it('rejects a generated biography', () => {
    expect(isRealBio(REAL_BIO, 'ai-generated')).toBe(false);
  });

  it('rejects page markup', () => {
    const markup = `${REAL_BIO} <smc-two-column header="A leader for all">`;

    expect(isRealBio(markup, 'scraped')).toBe(false);
  });

  it('rejects a JSON attribute stored as text', () => {
    expect(isRealBio(`{"content": "${REAL_BIO}"}`, 'scraped')).toBe(false);
  });

  it('applies the region’s noise patterns', () => {
    const noise = [/^Our Annual Report/i];

    expect(isRealBio(`Our Annual Report. ${REAL_BIO}`, 'scraped', noise)).toBe(
      false,
    );
  });
});

describe('districtKey', () => {
  it.each([
    ['5', '5'],
    ['05', '5'],
    ['District 5', '5'],
    ['Supervisorial District 05', '5'],
    ['At-Large', 'at-large'],
    ['', null],
    [null, null],
  ])('%p → %p', (input, expected) => {
    expect(districtKey(input)).toBe(expected);
  });
});

/**
 * The defects the county rollout found by accident (#1617, "Why"). Each
 * sync reported success; each replay is the data it left, and the check
 * that now says so. Subtask 6 re-runs these after tuning (issue acceptance).
 */
describe("replays of the rollout's defects", () => {
  it('#1605: Napa supervisors stored with empty contact details', () => {
    const facts = healthyCounty();
    facts.members.forEach((m) => (m.hasContact = false));

    expect(only(facts)).toMatchObject({
      checkId: 'representatives.contact',
      status: 'WARN',
      explainedBy: null,
    });
  });

  it('#1607: Napa and Solano configured a district layer that never loaded', () => {
    const facts = healthyCounty({
      districts: [],
      boundaryLayers: [
        { layer: 'COUNTY_SUPERVISOR_DISTRICT:sup-06055-', withShape: 0 },
      ],
    });

    const finding = only(facts);
    expect(finding).toMatchObject({
      checkId: 'boundaries.loaded',
      sampleIds: ['COUNTY_SUPERVISOR_DISTRICT:sup-06055-'],
    });
    expect(isUnexplainedFail(finding)).toBe(true);
  });

  it('#1611: a Sacramento supervisor dropped by a rejected email', () => {
    const facts = healthyCounty();
    facts.members = facts.members.filter((m) => m.district !== '5');

    const finding = only(facts);
    expect(finding).toMatchObject({
      checkId: 'representatives.members',
      measured: 4,
      threshold: 5,
      sampleIds: ['district-5'],
    });
    expect(isUnexplainedFail(finding)).toBe(true);
  });

  it("#1612: a Sacramento news feed stored as a supervisor's bio", () => {
    const feed = Array.from(
      { length: 12 },
      (_, i) =>
        `Constituent cases resolved: ${960 + i} About Filter Updates Clear ` +
        `Apply District News Event Calendar Read More`,
    ).join(' ');
    const facts = healthyCounty();
    facts.members[3] = member('4', { bio: feed, bioSource: 'scraped' });

    expect(only(facts)).toMatchObject({
      checkId: 'bios.real',
      sampleIds: ['rep-4'],
    });
  });

  it('#1615: Alameda measures that stored a submission form, not their text', () => {
    // The six partial packets held 1,132–5,107 characters against a county
    // median of 35,860: above the 500 floor, a fraction of their siblings.
    const facts = healthyCounty();
    const lengths = [1_132, 1_257, 2_016, 35_000, 36_000, 41_000, 77_000];
    facts.measures = lengths.map((textLength, i) => ({
      id: `measure-${i}`,
      textLength,
      hasElectionDate: true,
      analysed: true,
      analysisFailed: false,
    }));

    expect(only(facts)).toMatchObject({
      checkId: 'propositions.text-partial',
      status: 'WARN',
      sampleIds: ['measure-0', 'measure-1', 'measure-2'],
    });
  });

  it('San Mateo 2026-12-20: district page markup stored as every bio', () => {
    const facts = healthyCounty();
    facts.members = facts.members.map((m) =>
      member(m.district!, {
        bio: `<smc-two-column header="A leader for all"> ${REAL_BIO}`,
      }),
    );

    expect(only(facts)).toMatchObject({ checkId: 'bios.real', measured: 0 });
  });
});
