import { DbService } from '@opuspopuli/relationaldb-provider';
import {
  QualityAggregatesService,
  boundaryLayersOf,
  hasContact,
  noisePatternsOf,
  readableTypesOf,
} from './quality-aggregates.service';

/**
 * How the quality facts are read from config and rows (#1617). The SQL
 * itself runs against a real database in
 * `__tests__/integration/region/region-quality.integration.spec.ts`.
 */

describe('boundaryLayersOf', () => {
  it('lists TIGER and geoportal layers by type and fips prefix', () => {
    expect(
      boundaryLayersOf({
        boundarySources: {
          tigerLayers: [{ jurisdictionType: 'COUNTY' }],
          geoportalLayers: [
            {
              jurisdictionType: 'COUNTY_SUPERVISOR_DISTRICT',
              fipsPrefix: 'sup-06081-',
            },
          ],
        },
      }),
    ).toEqual([
      { type: 'COUNTY', prefix: '' },
      { type: 'COUNTY_SUPERVISOR_DISTRICT', prefix: 'sup-06081-' },
    ]);
  });

  it('lists none for a region without boundary sources', () => {
    expect(boundaryLayersOf({ dataSources: [] })).toEqual([]);
    expect(boundaryLayersOf(null)).toEqual([]);
  });
});

describe('readableTypesOf', () => {
  it('keeps a type with any source not declared unavailable', () => {
    const readable = readableTypesOf({
      dataSources: [
        { dataType: 'meetings' },
        { dataType: 'propositions', unavailable: { reason: 'browser-check' } },
        { dataType: 'campaign_finance', unavailable: { reason: 'not-found' } },
        { dataType: 'campaign_finance' },
      ],
    });

    expect([...readable].sort()).toEqual(['campaign_finance', 'meetings']);
  });
});

describe('hasContact', () => {
  it.each([
    [{ email: 'clerk@county.example' }, true],
    [{ website: 'https://county.example/d1' }, true],
    [{ offices: [{ name: 'Main', phone: '555-0100' }] }, true],
    [{ offices: [{ name: 'Main', address: '1 Main St' }] }, false],
    [{ email: '  ' }, false],
    [{}, false],
    [null, false],
    [{ offices: { phone: '555-0100' } }, false],
  ])('%j → %p', (contactInfo, expected) => {
    expect(hasContact(contactInfo)).toBe(expected);
  });
});

describe('noisePatternsOf', () => {
  it('compiles the configured patterns, case-insensitive', () => {
    const [pattern] = noisePatternsOf({ bioNoisePatterns: ['^Home\\b'] })!;

    expect(pattern.test('home page')).toBe(true);
  });

  it('skips a pattern that does not compile', () => {
    expect(
      noisePatternsOf({ bioNoisePatterns: ['(', 'Latest News'] })?.map(String),
    ).toEqual(['/Latest\\s+News/is']);
  });

  it('falls back to the defaults when none are configured', () => {
    expect(noisePatternsOf({ dataSources: [] })).toBeUndefined();
    expect(noisePatternsOf(undefined)).toBeUndefined();
  });
});

describe('QualityAggregatesService.factsFor', () => {
  const NOW = new Date('2026-12-20T12:00:00Z');

  function service(
    plugins: Record<string, { parentRegionId: string | null; config: unknown }>,
    raw: unknown[][],
  ) {
    const queue = [...raw];
    const db = {
      regionPlugin: {
        findUnique: jest.fn(({ where }: { where: { name: string } }) =>
          Promise.resolve(
            plugins[where.name]
              ? { name: where.name, ...plugins[where.name] }
              : null,
          ),
        ),
      },
      representative: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'rep-1',
            district: '1',
            photoUrl: ' ',
            contactInfo: { email: 'd1@county.example' },
            bio: 'A bio.',
            bioSource: 'scraped',
          },
        ]),
      },
      $queryRaw: jest.fn(() => Promise.resolve(queue.shift())),
    };
    return {
      db,
      quality: new QualityAggregatesService(db as unknown as DbService),
    };
  }

  it('answers null for a region with no plugin', async () => {
    const { quality } = service({}, []);

    expect(await quality.factsFor('nowhere')).toBeNull();
  });

  it('maps a state with no district layer, its own noise patterns, and empty answers', async () => {
    const { quality } = service(
      {
        state: {
          parentRegionId: null,
          config: {
            dataSources: [{ dataType: 'representatives' }],
            bioNoisePatterns: ['^Home'],
          },
        },
      },
      // meetings, measures, finance: no layers, so no boundary query
      [[], [], []],
    );

    const facts = await quality.factsFor('state', {
      now: NOW,
      previousMeetingTotal: 12,
    });

    expect(facts).toMatchObject({
      isCounty: false,
      districts: null,
      boundaryLayers: [],
      financeItems: 0,
      meetings: {
        total: 0,
        lastPastAt: null,
        nextAt: null,
        recentTotal: 0,
        recentWithAgenda: 0,
        previousTotal: 12,
      },
      members: [
        {
          id: 'rep-1',
          district: '1',
          hasPhoto: false,
          hasContact: true,
          bio: 'A bio.',
          bioSource: 'scraped',
        },
      ],
    });
    expect(facts!.bioNoisePatterns?.map(String)).toEqual(['/^Home/is']);
  });

  it('keys a county’s districts by its layer prefix and takes the state’s noise patterns', async () => {
    const { quality } = service(
      {
        county: {
          parentRegionId: 'state',
          config: {
            dataSources: [],
            boundarySources: {
              geoportalLayers: [
                {
                  jurisdictionType: 'COUNTY_SUPERVISOR_DISTRICT',
                  fipsPrefix: 'sup-06081-',
                },
              ],
            },
          },
        },
        state: {
          parentRegionId: null,
          config: { bioNoisePatterns: ['^Home'] },
        },
      },
      [
        [{ id: 'j-1', fips_code: 'sup-06081-1', name: 'D1', has_shape: true }],
        [
          {
            total: 3,
            last_past: NOW,
            next_at: null,
            recent_total: 2,
            recent_with_agenda: 1,
          },
        ],
        [
          {
            id: 'p-1',
            text_length: 900,
            has_election_date: true,
            analysed: false,
            analysis_failed: true,
          },
        ],
        [
          {
            type: 'COUNTY_SUPERVISOR_DISTRICT',
            prefix: 'sup-06081-',
            with_shape: 1,
          },
        ],
        [{ items: 4 }],
      ],
    );

    const facts = await quality.factsFor('county', { now: NOW });

    expect(facts).toMatchObject({
      isCounty: true,
      districts: [{ id: 'j-1', district: '1', hasShape: true }],
      meetings: { total: 3, lastPastAt: NOW, recentWithAgenda: 1 },
      measures: [
        {
          id: 'p-1',
          textLength: 900,
          hasElectionDate: true,
          analysed: false,
          analysisFailed: true,
        },
      ],
      boundaryLayers: [
        { layer: 'COUNTY_SUPERVISOR_DISTRICT:sup-06081-', withShape: 1 },
      ],
      financeItems: 4,
    });
    expect(facts!.bioNoisePatterns?.map(String)).toEqual(['/^Home/is']);
  });
});

describe('QualityAggregatesService.lastMeetingsCheck', () => {
  function service(rows: unknown[] | undefined) {
    const db = { $queryRaw: jest.fn().mockResolvedValue(rows) };
    return new QualityAggregatesService(db as unknown as DbService);
  }

  const drop = { checkId: 'meetings.count', status: 'FAIL' };

  it('answers null when no meetings sync was recorded', async () => {
    expect(await service([]).lastMeetingsCheck('county')).toBeNull();
    expect(await service(undefined).lastMeetingsCheck('county')).toBeNull();
  });

  it('carries the total and the drop check that sync recorded', async () => {
    const check = await service([
      {
        total: 40,
        findings: [{ checkId: 'meetings.recent', status: 'PASS' }, drop],
      },
    ]).lastMeetingsCheck('county', 'job-1');

    expect(check).toEqual({ meetingTotal: 40, countFinding: drop });
  });

  it('has no drop check where that sync had nothing to compare with', async () => {
    expect(
      await service([{ total: 40, findings: null }]).lastMeetingsCheck(
        'county',
      ),
    ).toEqual({ meetingTotal: 40, countFinding: null });
  });
});
