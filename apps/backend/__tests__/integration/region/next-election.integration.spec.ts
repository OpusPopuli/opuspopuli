/**
 * The next election a county faces (#1497), against a real `postgres_test`.
 *
 * `election_dates` holds calendar days, and "today" is a day in the state's
 * own time zone, so the edge of election day is tested on the database
 * rather than a mocked Prisma.
 */

import { DbService } from '@opuspopuli/relationaldb-provider';
import { RegionQueryService } from '../../../src/apps/region/src/domains/region-query.service';
import { RegionCacheService } from '../../../src/apps/region/src/domains/region-cache.service';
import { cleanDatabase, disconnectDatabase, getDbService } from '../utils';

/** The cache must never be reached: the answer holds an instant. */
function failingCache() {
  const fail = () => {
    throw new Error('nextElection must not use the region cache');
  };
  return { get: fail, set: fail, has: fail, delete: fail, keys: fail } as never;
}

const SOURCE = 'https://elections.example.gov/calendar';

describe('nextElection (#1497, real DB)', () => {
  let db: DbService;
  let query: RegionQueryService;

  beforeAll(async () => {
    db = await getDbService();
    query = new RegionQueryService(db, new RegionCacheService(failingCache()));
  });

  beforeEach(async () => {
    await cleanDatabase();
  });

  afterAll(async () => {
    await disconnectDatabase();
  });

  async function state(timezone?: string) {
    await db.regionPlugin.create({
      data: {
        name: 'test-state',
        displayName: 'Test State',
        version: '1',
        fipsCode: '06',
        enabled: true,
        config: timezone ? { regionId: 'test-state', timezone } : {},
      },
    });
  }

  async function county(fipsCode: string) {
    await db.jurisdiction.create({
      data: {
        name: `County ${fipsCode}`,
        type: 'COUNTY',
        level: 'COUNTY',
        stateCode: 'CA',
        fipsCode,
      },
    });
  }

  async function election(
    date: string,
    kind: string,
    fips: string | null = null,
    deadlines: { registration?: string; vbm?: string } = {},
  ) {
    await db.electionDate.create({
      data: {
        stateFips: '06',
        fips,
        date: new Date(`${date}T00:00:00Z`),
        kind,
        name: `${date} ${kind}`,
        registrationDeadline: deadlines.registration
          ? new Date(`${deadlines.registration}T00:00:00Z`)
          : null,
        vbmRequestDeadline: deadlines.vbm
          ? new Date(`${deadlines.vbm}T00:00:00Z`)
          : null,
        sourceUrl: SOURCE,
        retrievedAt: new Date('2026-07-01T00:00:00Z'),
      },
    });
  }

  describe('with a calendar', () => {
    beforeEach(async () => {
      await state('America/Los_Angeles');
      await county('06097');
      await county('06041');
      await election('2026-06-02', 'primary');
      await election('2026-11-03', 'general', null, {
        registration: '2026-10-19',
        vbm: '2026-10-27',
      });
      await election('2026-08-25', 'special', '06097');
      await election('2026-08-04', 'special', '06041');
    });

    it("gives the county its own special election when it's sooner", async () => {
      const next = await query.getNextElection(
        '06097',
        new Date('2026-07-01T12:00:00Z'),
      );
      expect(next).toEqual(
        expect.objectContaining({
          fips: '06097',
          date: '2026-08-25',
          kind: 'special',
          countySpecial: true,
          registrationDeadline: null,
        }),
      );
    });

    it("never gives a county another county's special election", async () => {
      const next = await query.getNextElection(
        '06001',
        new Date('2026-07-01T12:00:00Z'),
      );
      expect(next?.date).toBe('2026-11-03');
      expect(next?.countySpecial).toBe(false);
    });

    it('gives the deadlines as the source states them, as days', async () => {
      const next = await query.getNextElection(
        '06001',
        new Date('2026-09-01T12:00:00Z'),
      );
      expect(next).toEqual(
        expect.objectContaining({
          date: '2026-11-03',
          kind: 'general',
          name: '2026-11-03 general',
          registrationDeadline: '2026-10-19',
          vbmRequestDeadline: '2026-10-27',
          sourceUrl: SOURCE,
        }),
      );
    });

    it("keeps election day as next until it ends in the state's own time", async () => {
      // 9 pm Pacific on election day: already the 4th in UTC.
      const evening = await query.getNextElection(
        '06001',
        new Date('2026-11-04T05:00:00Z'),
      );
      expect(evening?.date).toBe('2026-11-03');
      // 1 am Pacific the day after: past, and nothing later is loaded.
      expect(
        await query.getNextElection('06001', new Date('2026-11-04T09:00:00Z')),
      ).toBeNull();
    });
  });

  it("with no time zone in config, holds election day until it's ended everywhere", async () => {
    await state();
    await election('2026-11-03', 'general');
    // 11 pm on the 3rd at UTC-12, the last place it is still the 3rd.
    const late = await query.getNextElection(
      '06001',
      new Date('2026-11-04T11:00:00Z'),
    );
    expect(late?.date).toBe('2026-11-03');
  });

  it('is null when the calendar holds no future election', async () => {
    await state('America/Los_Angeles');
    await election('2026-06-02', 'primary');
    expect(
      await query.getNextElection('06097', new Date('2026-07-01T12:00:00Z')),
    ).toBeNull();
  });

  describe("the county's measures on that ballot", () => {
    beforeEach(async () => {
      await state('America/Los_Angeles');
      await election('2026-11-03', 'general');
      await db.regionPlugin.create({
        data: {
          name: 'test-sonoma',
          displayName: 'test-sonoma',
          version: '1',
          fipsCode: '06097',
          enabled: true,
          config: { regionId: 'test-sonoma' },
        },
      });
      for (const [letter, date] of [
        ['ab', '2026-11-03'],
        ['d', '2026-11-03'],
        ['a', '2026-06-02'],
      ]) {
        await db.proposition.create({
          data: {
            externalId: `test-sonoma-${date}-measure-${letter}`,
            title: `Measure ${letter.toUpperCase()}`,
            summary: 's',
            regionPluginName: 'test-sonoma',
            electionDate: new Date(`${date}T00:00:00Z`),
          },
        });
      }
    });

    it('lists them in ballot order, and only that day', async () => {
      const next = await query.getNextElection(
        '06097',
        new Date('2026-07-01T12:00:00Z'),
      );
      expect(next?.measuresLoaded).toBe(true);
      expect(next?.measures.map((m) => m.title)).toEqual([
        'Measure D',
        'Measure AB',
      ]);
    });

    it('says not loaded for a county whose measures are not in the record', async () => {
      const next = await query.getNextElection(
        '06001',
        new Date('2026-07-01T12:00:00Z'),
      );
      expect(next?.measuresLoaded).toBe(false);
      expect(next?.measures).toEqual([]);
    });
  });
});
