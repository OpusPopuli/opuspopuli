/**
 * stateLegislature(fips) integration tests (#1553).
 *
 * Against a real `postgres_test`: the answer finds the county's state by
 * its STATE row and counts each chamber's districts from the drawn map,
 * which carries their source. A mocked Prisma would prove the mapping
 * runs, not that the joins and the grouping are right.
 */

import { DbService } from '@opuspopuli/relationaldb-provider';
import { StateLegislatureQueryService } from '../../../src/apps/region/src/domains/state-legislature-query.service';
import { REGION_FRAME } from '../../../src/apps/region/src/domains/shapes/shapes-builder.service';
import { cleanDatabase, disconnectDatabase, getDbService } from '../utils';

const LOWER = {
  sourceName: 'Example State Legislative Districts - Lower',
  sourceUrl: 'https://boundaries.example.gov/legislative/lower',
  retrievedAt: new Date('2026-12-03T23:04:57.000Z'),
};
const UPPER = {
  sourceName: 'Example State Legislative Districts - Upper',
  sourceUrl: 'https://boundaries.example.gov/legislative/upper',
  retrievedAt: new Date('2026-12-03T23:04:57.000Z'),
};

type Chamber = 'STATE_ASSEMBLY_DISTRICT' | 'STATE_SENATE_DISTRICT';

describe('stateLegislature (#1553, real DB)', () => {
  let db: DbService;
  let query: StateLegislatureQueryService;

  beforeAll(async () => {
    db = await getDbService();
    query = new StateLegislatureQueryService(db);
  });

  beforeEach(async () => {
    await cleanDatabase();
  });

  afterAll(async () => {
    await disconnectDatabase();
  });

  /** A state, and the region frame its map is drawn in. */
  async function state(fipsCode: string, stateCode: string) {
    const row = await db.jurisdiction.create({
      data: {
        name: `State ${stateCode}`,
        type: 'STATE',
        level: 'STATE',
        stateCode,
        fipsCode,
      },
    });
    await db.shapeFrame.upsert({
      where: { frameKey: REGION_FRAME },
      create: {
        frameKey: REGION_FRAME,
        viewBox: [0, 0, 100, 100],
        insetViewBox: [],
        projectionSrid: 3310,
      },
      update: {},
    });
    return row;
  }

  /** `count` districts of a chamber, drawn from `source`. */
  async function districts(
    stateCode: string,
    type: Chamber,
    count: number,
    source: typeof LOWER,
    drawn = true,
  ) {
    for (let i = 1; i <= count; i++) {
      const district = await db.jurisdiction.create({
        data: {
          name: `${type} ${stateCode} ${i}`,
          type,
          level: 'STATE',
          stateCode,
        },
      });
      await db.$executeRaw`
        UPDATE jurisdictions
           SET boundary = ST_GeomFromText('MULTIPOLYGON(((0 0,1 0,1 1,0 1,0 0)))', 4326)::geography
         WHERE id = ${district.id}`;
      if (!drawn) continue;
      await db.jurisdictionShape.create({
        data: {
          frameKey: REGION_FRAME,
          jurisdictionId: district.id,
          path: 'M0 0h9v9Z',
          ...source,
        },
      });
    }
  }

  it("counts each chamber's drawn districts, lower first, with their source", async () => {
    await state('06', 'CA');
    await districts('CA', 'STATE_SENATE_DISTRICT', 4, UPPER);
    await districts('CA', 'STATE_ASSEMBLY_DISTRICT', 8, LOWER);
    const answer = await query.forCounty('06097');
    expect(answer).toEqual({
      fips: '06097',
      chambers: [
        { type: 'STATE_ASSEMBLY_DISTRICT', districts: 8, ...LOWER },
        { type: 'STATE_SENATE_DISTRICT', districts: 4, ...UPPER },
      ],
    });
  });

  it("counts only the county's own state", async () => {
    await state('06', 'CA');
    await state('41', 'OR');
    await districts('CA', 'STATE_ASSEMBLY_DISTRICT', 3, LOWER);
    await districts('OR', 'STATE_ASSEMBLY_DISTRICT', 6, LOWER);
    const [lower] = (await query.forCounty('41001')).chambers;
    expect(lower.districts).toBe(6);
  });

  it('leaves out a chamber not wholly drawn: its count would overstate each share', async () => {
    await state('06', 'CA');
    await districts('CA', 'STATE_ASSEMBLY_DISTRICT', 3, LOWER);
    await districts('CA', 'STATE_ASSEMBLY_DISTRICT', 2, LOWER, false);
    await districts('CA', 'STATE_SENATE_DISTRICT', 2, UPPER);
    const { chambers } = await query.forCounty('06097');
    expect(chambers.map((c) => c.type)).toEqual(['STATE_SENATE_DISTRICT']);
  });

  it('leaves out a chamber drawn from more than one source: its count has no one citation', async () => {
    await state('06', 'CA');
    await districts('CA', 'STATE_ASSEMBLY_DISTRICT', 2, LOWER);
    await districts('CA', 'STATE_ASSEMBLY_DISTRICT', 2, {
      ...LOWER,
      sourceUrl: 'https://other.example.gov/lower',
    });
    await districts('CA', 'STATE_SENATE_DISTRICT', 2, UPPER);
    const { chambers } = await query.forCounty('06097');
    expect(chambers.map((c) => c.type)).toEqual(['STATE_SENATE_DISTRICT']);
  });

  it('has no chambers for a state not in the record', async () => {
    expect(await query.forCounty('06097')).toEqual({
      fips: '06097',
      chambers: [],
    });
  });
});
