/**
 * The governments that share a county (#1484), against a real
 * `postgres_test`.
 *
 * Membership is geometry (PostGIS), so it's tested on the database rather
 * than a mocked Prisma. The county is a 1°×1° square; every fixture is a
 * square placed against it.
 */

import { DbService } from '@opuspopuli/relationaldb-provider';
import { CountyGovernmentsQueryService } from '../../../src/apps/region/src/domains/county-governments-query.service';
import { RegionCacheService } from '../../../src/apps/region/src/domains/region-cache.service';
import { cleanDatabase, disconnectDatabase, getDbService } from '../utils';

type Type =
  | 'COUNTY'
  | 'CITY'
  | 'SCHOOL_DISTRICT_UNIFIED'
  | 'SCHOOL_DISTRICT_ELEMENTARY'
  | 'SCHOOL_DISTRICT_HIGH'
  | 'FIRE_DISTRICT';

const LEVEL: Record<Type, string> = {
  COUNTY: 'COUNTY',
  CITY: 'MUNICIPAL',
  SCHOOL_DISTRICT_UNIFIED: 'DISTRICT',
  SCHOOL_DISTRICT_ELEMENTARY: 'DISTRICT',
  SCHOOL_DISTRICT_HIGH: 'DISTRICT',
  FIRE_DISTRICT: 'DISTRICT',
};

describe('countyGovernments (#1484, real DB)', () => {
  let db: DbService;
  let query: CountyGovernmentsQueryService;

  beforeAll(async () => {
    db = await getDbService();
    query = new CountyGovernmentsQueryService(db);
  });

  beforeEach(async () => {
    await cleanDatabase();
  });

  afterAll(async () => {
    await disconnectDatabase();
  });

  /** A jurisdiction whose boundary is the square [x0,x1]×[y0,y1], or none. */
  async function place(
    name: string,
    type: Type,
    fipsCode: string | null,
    square: [number, number, number, number] | null,
  ) {
    const row = await db.jurisdiction.create({
      data: {
        name,
        type,
        level: LEVEL[type] as never,
        stateCode: 'CA',
        fipsCode,
      },
    });
    if (square) {
      const [x0, y0, x1, y1] = square;
      const wkt = `MULTIPOLYGON(((${x0} ${y0},${x1} ${y0},${x1} ${y1},${x0} ${y1},${x0} ${y0})))`;
      await db.$executeRaw`
        UPDATE jurisdictions
           SET boundary = ST_GeomFromText(${wkt}, 4326)::geography
         WHERE id = ${row.id}`;
    }
    return row;
  }

  const names = (list: { name: string }[]) => list.map((g) => g.name);

  describe('a county with its boundary loaded', () => {
    beforeEach(async () => {
      await place('Test County', 'COUNTY', '06097', [0, 0, 1, 1]);
      // Inside.
      await place('Alder city', 'CITY', '0600001', [0.1, 0.1, 0.3, 0.3]);
      // Touches the county's edge from outside: 0% inside.
      await place('Neighbour city', 'CITY', '0600002', [1, 0.2, 1.2, 0.4]);
      // Serves two counties: 40% of it inside.
      await place(
        'Straddle Unified School District',
        'SCHOOL_DISTRICT_UNIFIED',
        'unsd-0600003',
        [0.8, 0.5, 1.3, 0.7],
      );
      // A sliver inside: 0.5% of it, from misaligned lines.
      await place(
        'Sliver Elementary School District',
        'SCHOOL_DISTRICT_ELEMENTARY',
        'elsd-0600004',
        [0.999, 0.1, 1.199, 0.3],
      );
      await place(
        'Birch High School District',
        'SCHOOL_DISTRICT_HIGH',
        'scsd-0600005',
        [0.4, 0.4, 0.9, 0.9],
      );
      // A service area, not a government: never counted.
      await place('Alder FD', 'FIRE_DISTRICT', null, [0.1, 0.1, 0.3, 0.3]);
    });

    it('lists the cities and school districts with a real share of the county, by name', async () => {
      const result = await query.forCounty('06097');
      expect(result.fips).toBe('06097');
      expect(result.loaded).toBe(true);
      expect(names(result.cities)).toEqual(['Alder city']);
      expect(names(result.schoolDistricts)).toEqual([
        'Birch High School District',
        'Straddle Unified School District',
      ]);
    });

    it('carries each as a jurisdiction, with its type and code', async () => {
      const { schoolDistricts } = await query.forCounty('06097');
      expect(schoolDistricts[1]).toEqual(
        expect.objectContaining({
          type: 'SCHOOL_DISTRICT_UNIFIED',
          level: 'DISTRICT',
          stateCode: 'CA',
          fipsCode: 'unsd-0600003',
        }),
      );
    });

    it('counts a city and a school district sharing digits once each, in its own list (#1526)', async () => {
      await place('Cedar city', 'CITY', '0614190', [0.5, 0.1, 0.6, 0.2]);
      await place(
        'Cedar High School District',
        'SCHOOL_DISTRICT_HIGH',
        'scsd-0614190',
        [0.5, 0.1, 0.7, 0.3],
      );
      const result = await query.forCounty('06097');
      expect(names(result.cities)).toEqual(['Alder city', 'Cedar city']);
      expect(names(result.schoolDistricts)).toContain(
        'Cedar High School District',
      );
      const ids = [...result.cities, ...result.schoolDistricts].map(
        (g) => g.id,
      );
      expect(new Set(ids).size).toBe(ids.length);
    });
  });

  it('repairs an invalid boundary rather than fail the county', async () => {
    await place('Test County', 'COUNTY', '06097', [0, 0, 1, 1]);
    await place('Alder city', 'CITY', '0600001', [0.1, 0.1, 0.3, 0.3]);
    // A self-intersecting ring (a bowtie) across the county line, which
    // GEOS refuses to intersect as it is.
    const bowtie = await db.jurisdiction.create({
      data: {
        name: 'Bowtie Unified School District',
        type: 'SCHOOL_DISTRICT_UNIFIED',
        level: 'DISTRICT',
        stateCode: 'CA',
        fipsCode: 'unsd-0600010',
      },
    });
    await db.$executeRaw`
      UPDATE jurisdictions
         SET boundary = ST_GeomFromText(
               'MULTIPOLYGON(((0.6 0.6,1.4 0.9,1.4 0.6,0.6 0.9,0.6 0.6)))', 4326
             )::geography
       WHERE id = ${bowtie.id}`;
    const [{ valid }] = await db.$queryRaw<{ valid: boolean }[]>`
      SELECT ST_IsValid(boundary::geometry) AS valid FROM jurisdictions WHERE id = ${bowtie.id}`;
    expect(valid).toBe(false);

    const result = await query.forCounty('06097');
    expect(names(result.cities)).toEqual(['Alder city']);
    expect(names(result.schoolDistricts)).toEqual([
      'Bowtie Unified School District',
    ]);
  });

  it('skips a shape with no area', async () => {
    await place('Test County', 'COUNTY', '06097', [0, 0, 1, 1]);
    await place('Flat city', 'CITY', '0600011', [0.5, 0.1, 0.5, 0.3]);
    expect(names((await query.forCounty('06097')).cities)).toEqual([]);
  });

  it('is not loaded for a county without a boundary', async () => {
    await place('Unmapped County', 'COUNTY', '06003', null);
    await place('Inside city', 'CITY', '0600009', [0.1, 0.1, 0.2, 0.2]);
    expect(await query.forCounty('06003')).toEqual({
      fips: '06003',
      loaded: false,
      cities: [],
      schoolDistricts: [],
    });
  });

  it('answers from the cache, whole, once it has read a county', async () => {
    await place('Test County', 'COUNTY', '06097', [0, 0, 1, 1]);
    await place('Alder city', 'CITY', '0600001', [0.1, 0.1, 0.3, 0.3]);
    const store = new Map<string, string>();
    const cached = new CountyGovernmentsQueryService(
      db,
      new RegionCacheService({
        get: async (k: string) => store.get(k),
        set: async (k: string, v: string) => void store.set(k, v),
        keys: async () => [...store.keys()],
        delete: async (k: string) => store.delete(k),
      } as never),
    );

    const first = await cached.forCounty('06097');
    await place('Later city', 'CITY', '0600012', [0.5, 0.5, 0.6, 0.6]);
    const second = await cached.forCounty('06097');

    expect(second).toEqual(first);
    expect(names(second.cities)).toEqual(['Alder city']);
  });

  it('is not loaded for a code no county has', async () => {
    expect((await query.forCounty('99999')).loaded).toBe(false);
  });

  it("doesn't take a city's code for a county's", async () => {
    await place('Odd city', 'CITY', '06041', [0, 0, 1, 1]);
    expect((await query.forCounty('06041')).loaded).toBe(false);
  });
});
