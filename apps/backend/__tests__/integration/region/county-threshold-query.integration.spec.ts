/**
 * CountyThresholdQueryService integration tests (#1108).
 *
 * Against a real `postgres_test`, because the read path is raw SQL joining
 * `county_thresholds` to `jurisdictions` and then to `county_adjacency`. A
 * mocked Prisma would prove the mapping code runs, not that the query returns
 * the right counties in the right order.
 */

import { DbService, Prisma } from '@opuspopuli/relationaldb-provider';
import { CountyThresholdQueryService } from '../../../src/apps/region/src/domains/county-threshold-query.service';
import {
  cleanDatabase,
  disconnectDatabase,
  getDbService,
  loadStateRegion,
} from '../utils';

/** Three counties in a row: Alpine — Nevada — Placer. */
const COUNTIES = [
  { fips: '06003', name: 'Alpine County', votes: 619, registered: 800 },
  { fips: '06057', name: 'Nevada County', votes: 50737, registered: 76423 },
  { fips: '06061', name: 'Placer County', votes: 200000, registered: 280000 },
];

describe('CountyThresholdQueryService (#1108, real DB)', () => {
  let db: DbService;
  let svc: CountyThresholdQueryService;

  beforeAll(async () => {
    db = await getDbService();
    svc = new CountyThresholdQueryService(db);
  });

  beforeEach(async () => {
    await cleanDatabase();
    await loadStateRegion(db, '06');
    for (const c of COUNTIES) {
      await db.jurisdiction.create({
        data: {
          name: c.name,
          type: 'COUNTY',
          level: 'COUNTY',
          stateCode: 'CA',
          fipsCode: c.fips,
        },
      });
      await db.countyThreshold.create({
        data: {
          fips: c.fips,
          gubernatorialVotes: c.votes,
          gubernatorialYear: 2022,
          registeredVoters: c.registered,
          sourceUrl:
            'https://elections.cdn.sos.ca.gov/sov/2022-general/sov/19-governor.xlsx',
          retrievedAt: new Date('2026-09-03T00:00:00Z'),
        },
      });
    }
    // Alpine <-> Nevada <-> Placer, both directions as the loader writes them.
    for (const [a, b] of [
      ['06003', '06057'],
      ['06057', '06061'],
    ]) {
      await db.countyAdjacency.createMany({
        data: [
          { fips: a, neighbor: b },
          { fips: b, neighbor: a },
        ],
      });
    }
  });

  afterAll(async () => {
    await disconnectDatabase();
  });

  it('returns every county with its derived figures', async () => {
    const counties = await svc.findAll();

    expect(counties).toHaveLength(3);
    const nevada = counties.find((c) => c.fips === '06057');
    expect(nevada?.name).toBe('Nevada County');
    expect(nevada?.gubernatorialVotes).toBe(50737);
    expect(nevada?.signaturesRequired).toBe(5074);
    expect(nevada?.shareOfRegistered).toBeCloseTo(5074 / 76423, 10);
    expect(nevada?.gubernatorialYear).toBe(2022);
  });

  it('orders cheapest first and ranks from 1', async () => {
    const counties = await svc.findAll();

    expect(counties.map((c) => c.name)).toEqual([
      'Alpine County',
      'Nevada County',
      'Placer County',
    ]);
    expect(counties.map((c) => c.rank)).toEqual([1, 2, 3]);
  });

  it('resolves cheapest neighbour through county_adjacency', async () => {
    const counties = await svc.findAll();

    // Nevada touches Alpine (62) and Placer (20,000) — Alpine wins.
    const nevada = counties.find((c) => c.fips === '06057');
    expect(nevada?.cheapestNeighbor?.name).toBe('Alpine County');
    expect(nevada?.cheapestNeighbor?.signaturesRequired).toBe(62);

    // Placer touches only Nevada, so its cheapest neighbour is Nevada even
    // though Nevada is not the cheapest county overall.
    const placer = counties.find((c) => c.fips === '06061');
    expect(placer?.cheapestNeighbor?.name).toBe('Nevada County');
  });

  it('exposes provenance on every row', async () => {
    const counties = await svc.findAll();

    for (const c of counties) {
      expect(c.sourceUrl).toContain('19-governor.xlsx');
      expect(c.retrievedAt).toBeInstanceOf(Date);
    }
  });

  it('cites the population by its own source, apart from the votes (#1476)', async () => {
    await db.countyThreshold.update({
      where: { fips: '06003' },
      data: {
        population: 1099,
        populationSource: 'https://www.census.gov/population-estimates.csv',
        populationAsOf: new Date('2025-07-01'),
      },
    });

    const counties = await svc.findAll();
    const alpine = counties.find((c) => c.fips === '06003');
    expect(alpine?.population).toBe(1099);
    expect(alpine?.populationSource).toBe(
      'https://www.census.gov/population-estimates.csv',
    );
    expect(alpine?.populationAsOf?.toISOString().slice(0, 10)).toBe(
      '2025-07-01',
    );
    expect(alpine?.sourceUrl).toContain('19-governor.xlsx');

    // No figure, no citation.
    const placer = counties.find((c) => c.fips === '06061');
    expect(placer?.population).toBeNull();
    expect(placer?.populationSource).toBeNull();
    expect(placer?.populationAsOf).toBeNull();
  });

  it('returns an empty list rather than throwing when nothing is loaded', async () => {
    await cleanDatabase();
    await expect(svc.findAll()).resolves.toEqual([]);
  });

  it("computes every threshold under the state's declared rule, unchanged (#1559)", async () => {
    const counties = await svc.findAll();

    // The figures before the rule moved to config: 10% of the votes, up.
    expect(counties.map((c) => [c.fips, c.signaturesRequired, c.rank])).toEqual(
      [
        ['06003', Math.ceil(619 / 10), 1],
        ['06057', Math.ceil(50737 / 10), 2],
        ['06061', Math.ceil(200000 / 10), 3],
      ],
    );
    expect(counties[0].legalBasis).toMatchObject({
      share: 0.1,
      specialElectionShare: 0.2,
      denominator: 'governor_votes',
    });
    expect(counties[0].legalBasis?.url).toMatch(/^https:\/\//);
  });

  it('lists no county whose state declares no rule', async () => {
    const state = await db.regionPlugin.findFirstOrThrow({
      where: { fipsCode: '06' },
    });
    const config = structuredClone(state.config) as {
      dataSources: { legalBasis?: { share?: number } }[];
    };
    for (const source of config.dataSources) delete source.legalBasis?.share;
    await db.regionPlugin.update({
      where: { id: state.id },
      data: { config: config as unknown as Prisma.InputJsonValue },
    });

    await expect(svc.findAll()).resolves.toEqual([]);
    await expect(svc.statewide()).resolves.toBeNull();
  });

  it("states the state's own requirements from its counties' votes", async () => {
    const statewide = await svc.statewide();

    // 619 + 50,737 + 200,000, at the state's shares, rounded to the nearest.
    expect(statewide).toMatchObject({
      votes: 251_356,
      year: 2022,
      statuteShare: 0.05,
      amendmentShare: 0.08,
      statuteSignatures: Math.round(251_356 * 0.05),
      amendmentSignatures: Math.round(251_356 * 0.08),
      denominator: 'governor_votes',
    });
    expect(statewide?.url).toMatch(/^https:\/\//);
    expect(statewide?.sourceUrl).toContain('19-governor.xlsx');
  });

  it('states no statewide figure across two elections', async () => {
    await db.countyThreshold.update({
      where: { fips: '06003' },
      data: { gubernatorialYear: 2018 },
    });

    await expect(svc.statewide()).resolves.toBeNull();
  });
});
