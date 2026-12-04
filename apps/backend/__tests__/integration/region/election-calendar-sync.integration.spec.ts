/**
 * Writing an election calendar (#1496), against a real `postgres_test`.
 *
 * Reading the pages is the pipeline's (scraping-pipeline election-dates
 * spec); this is the write: the upsert on the table's NULLS NOT DISTINCT
 * key, in one transaction, and the next-election read of what it wrote.
 */

import type { ElectionDate } from '@opuspopuli/common';
import { DbService } from '@opuspopuli/relationaldb-provider';
import { ElectionCalendarSyncService } from '../../../src/apps/region/src/domains/election-calendar-sync.service';
import { RegionQueryService } from '../../../src/apps/region/src/domains/region-query.service';
import { RegionCacheService } from '../../../src/apps/region/src/domains/region-cache.service';
import { cleanDatabase, disconnectDatabase, getDbService } from '../utils';

const ORIGIN = 'https://elections.example.gov';
const STATE = { stateFips: '06', fips: null };

const PRIMARY: ElectionDate = {
  name: 'Primary Election',
  kind: 'primary',
  date: '2028-03-07',
  registrationDeadline: '2028-02-21',
  sourceUrl: `${ORIGIN}/2028-primary/key-dates`,
};
const GENERAL: ElectionDate = {
  name: 'General Election',
  kind: 'general',
  date: '2028-11-07',
  registrationDeadline: '2028-10-23',
  vbmRequestDeadline: '2028-10-31',
  sourceUrl: `${ORIGIN}/2028-general/key-dates`,
};

describe('election calendar write (#1496, real DB)', () => {
  let db: DbService;
  let calendar: ElectionCalendarSyncService;

  beforeAll(async () => {
    db = await getDbService();
    calendar = new ElectionCalendarSyncService(db);
  });

  beforeEach(async () => {
    await cleanDatabase();
  });

  afterAll(async () => {
    await disconnectDatabase();
  });

  const rows = () =>
    db.electionDate.findMany({
      orderBy: { date: 'asc' },
      select: {
        stateFips: true,
        fips: true,
        kind: true,
        name: true,
        date: true,
        registrationDeadline: true,
        vbmRequestDeadline: true,
        sourceUrl: true,
      },
    });

  it('writes each election with its deadlines and the page they came from', async () => {
    expect(await calendar.write([PRIMARY, GENERAL], STATE)).toEqual({
      created: 2,
      updated: 0,
      skipped: 0,
    });
    expect(await rows()).toEqual([
      {
        stateFips: '06',
        fips: null,
        kind: 'primary',
        name: 'Primary Election',
        date: new Date('2028-03-07T00:00:00Z'),
        registrationDeadline: new Date('2028-02-21T00:00:00Z'),
        vbmRequestDeadline: null,
        sourceUrl: `${ORIGIN}/2028-primary/key-dates`,
      },
      {
        stateFips: '06',
        fips: null,
        kind: 'general',
        name: 'General Election',
        date: new Date('2028-11-07T00:00:00Z'),
        registrationDeadline: new Date('2028-10-23T00:00:00Z'),
        vbmRequestDeadline: new Date('2028-10-31T00:00:00Z'),
        sourceUrl: `${ORIGIN}/2028-general/key-dates`,
      },
    ]);
  });

  it('updates in place on the next sync, so a corrected deadline replaces the old one', async () => {
    await calendar.write([PRIMARY, GENERAL], STATE);
    const result = await calendar.write(
      [PRIMARY, { ...GENERAL, registrationDeadline: '2028-10-24' }],
      STATE,
    );
    expect(result).toEqual({ created: 0, updated: 2, skipped: 0 });
    expect(await db.electionDate.count()).toBe(2);
    const general = (await rows()).find((r) => r.kind === 'general');
    expect(general?.registrationDeadline).toEqual(
      new Date('2028-10-24T00:00:00Z'),
    );
  });

  it('keeps two states apart, and skips an election with no source page', async () => {
    await calendar.write([GENERAL], STATE);
    const result = await calendar.write(
      [GENERAL, { ...PRIMARY, sourceUrl: undefined }],
      { stateFips: '41', fips: null },
    );
    expect(result).toEqual({ created: 1, updated: 0, skipped: 1 });
    expect(await db.electionDate.count()).toBe(2);
  });

  it("files a county's own election under the county, apart from the state's", async () => {
    await db.jurisdiction.create({
      data: {
        name: 'Test County',
        type: 'COUNTY',
        level: 'COUNTY',
        stateCode: 'CA',
        fipsCode: '06097',
      },
    });
    const special: ElectionDate = {
      name: 'Special Election',
      kind: 'special',
      date: '2028-11-07',
      registrationDeadline: '2028-10-23',
      sourceUrl: `${ORIGIN}/county-special`,
    };
    await calendar.write([GENERAL], STATE);
    await calendar.write([special], { stateFips: '06', fips: '06097' });

    const filed = await db.electionDate.findMany({
      orderBy: { kind: 'asc' },
      select: { kind: true, fips: true },
    });
    expect(filed).toEqual([
      { kind: 'general', fips: null },
      { kind: 'special', fips: '06097' },
    ]);
  });

  it('writes nothing when one row fails, in one transaction', async () => {
    await expect(
      calendar.write(
        [PRIMARY, { ...GENERAL, registrationDeadline: 'not a day' }],
        STATE,
      ),
    ).rejects.toThrow();
    expect(await db.electionDate.count()).toBe(0);
  });

  it('feeds nextElection: the written primary is the next election', async () => {
    await calendar.write([PRIMARY, GENERAL], STATE);
    const query = new RegionQueryService(
      db,
      new RegionCacheService({} as never),
    );
    expect(
      await query.getNextElection('06097', new Date('2027-06-01T12:00:00Z')),
    ).toEqual(
      expect.objectContaining({
        date: '2028-03-07',
        kind: 'primary',
        registrationDeadline: '2028-02-21',
        vbmRequestDeadline: null,
        sourceUrl: `${ORIGIN}/2028-primary/key-dates`,
      }),
    );
  });
});
