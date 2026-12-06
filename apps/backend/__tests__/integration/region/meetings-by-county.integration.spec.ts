/**
 * Meetings by county (#1482), against a real `postgres_test`.
 *
 * The answers join `region_plugins` (which region covers a county) to
 * `meetings.region_id`, and the backfill is SQL in the migration itself, so
 * both are tested on the database rather than a mocked Prisma.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DbService } from '@opuspopuli/relationaldb-provider';
import type { ICache } from '@opuspopuli/common';
import { RegionQueryService } from '../../../src/apps/region/src/domains/region-query.service';
import { RegionCacheService } from '../../../src/apps/region/src/domains/region-cache.service';
import { cleanDatabase, disconnectDatabase, getDbService } from '../utils';

function noCache(): ICache<string> {
  return {
    get: () => undefined,
    set: () => undefined,
    has: () => false,
    delete: () => false,
    keys: () => [],
    clear: () => undefined,
    size: 0,
    destroy: () => undefined,
  } as unknown as ICache<string>;
}

/** The migration's backfill statements, run as the migration runs them. */
function backfillStatements(): string[] {
  const sql = readFileSync(
    join(
      __dirname,
      '../../../../../packages/relationaldb-provider/prisma/migrations/20261130120000_meetings_region_id/migration.sql',
    ),
    'utf8',
  );
  return sql
    .split(';')
    .map((statement) =>
      statement
        .split('\n')
        .filter((line) => !line.trim().startsWith('--'))
        .join('\n')
        .trim(),
    )
    .filter((statement) => statement.startsWith('UPDATE'));
}

const NOW = new Date('2026-11-30T12:00:00Z');
const day = (offset: number) => new Date(NOW.getTime() + offset * 86_400_000);

describe('meetings by county (#1482, real DB)', () => {
  let db: DbService;
  let query: RegionQueryService;

  beforeAll(async () => {
    db = await getDbService();
    query = new RegionQueryService(db, new RegionCacheService(noCache()));
  });

  beforeEach(async () => {
    await cleanDatabase();
  });

  afterAll(async () => {
    await disconnectDatabase();
  });

  async function plugin(name: string, fipsCode: string, enabled = true) {
    await db.regionPlugin.create({
      data: { name, displayName: name, version: '1', fipsCode, enabled },
    });
  }

  async function meeting(
    externalId: string,
    scheduledAt: Date,
    regionId: string | null,
  ) {
    await db.meeting.create({
      data: {
        externalId,
        title: externalId,
        body: 'Board of Supervisors',
        scheduledAt,
        regionId,
      },
    });
  }

  describe('upcomingMeetings', () => {
    beforeEach(async () => {
      await plugin('test-sonoma', '06097');
      await plugin('test-marin', '06041');
      await meeting('sonoma-past', day(-1), 'test-sonoma');
      await meeting('sonoma-later', day(9), 'test-sonoma');
      await meeting('sonoma-next', day(2), 'test-sonoma');
      await meeting('marin-next', day(1), 'test-marin');
      await meeting('unkeyed-next', day(1), null);
    });

    it("lists a county's own upcoming meetings, soonest first", async () => {
      const meetings = await query.getUpcomingMeetings('06097', 5, NOW);
      expect(meetings.map((m) => m.externalId)).toEqual([
        'sonoma-next',
        'sonoma-later',
      ]);
    });

    it('takes at most `take`', async () => {
      const meetings = await query.getUpcomingMeetings('06097', 1, NOW);
      expect(meetings.map((m) => m.externalId)).toEqual(['sonoma-next']);
    });

    it('returns nothing for a county no region covers', async () => {
      expect(await query.getUpcomingMeetings('06003', 5, NOW)).toEqual([]);
    });

    it('returns nothing for a switched-off region', async () => {
      await plugin('test-yolo', '06113', false);
      await meeting('yolo-next', day(1), 'test-yolo');
      expect(await query.getUpcomingMeetings('06113', 5, NOW)).toEqual([]);
    });
  });

  describe('meetingsCount', () => {
    const LEGISTAR = 'https://webapi.example.com/v1/test-sonoma/events';

    async function sonoma(config: object = {}) {
      await db.regionPlugin.create({
        data: {
          name: 'test-sonoma',
          displayName: 'test-sonoma',
          version: '1',
          fipsCode: '06097',
          enabled: true,
          config: {
            dataSources: [
              { url: LEGISTAR, dataType: 'meetings' },
              { url: 'https://example.com/board', dataType: 'representatives' },
            ],
            ...config,
          },
        },
      });
    }

    it("counts the meetings a county has held since a date, with the record's source", async () => {
      await sonoma();
      await meeting('a', day(-400), 'test-sonoma');
      await meeting('b', day(-30), 'test-sonoma');
      await meeting('c', day(-3), 'test-sonoma');
      await meeting('later', day(4), 'test-sonoma');
      await meeting('other', day(-3), 'test-marin');

      const answer = await query.getMeetingsCount('06097', day(-365), NOW);
      expect(answer).toEqual({
        fips: '06097',
        since: day(-365),
        count: 2,
        sourceUrl: LEGISTAR,
        retrievedAt: expect.any(Date),
      });
    });

    it('leaves out a deleted meeting, even one that would reach back', async () => {
      await sonoma();
      await meeting('old', day(-400), 'test-sonoma');
      await meeting('b', day(-30), 'test-sonoma');
      await db.meeting.update({
        where: { externalId: 'old' },
        data: { deletedAt: NOW },
      });
      expect(await query.getMeetingsCount('06097', day(-365), NOW)).toBeNull();
    });

    it('counts a meeting held earlier today, not one later today', async () => {
      await sonoma();
      await meeting('a', day(-400), 'test-sonoma');
      await meeting(
        'morning',
        new Date(NOW.getTime() - 3_600_000),
        'test-sonoma',
      );
      await meeting(
        'evening',
        new Date(NOW.getTime() + 3_600_000),
        'test-sonoma',
      );
      const answer = await query.getMeetingsCount('06097', day(-365), NOW);
      expect(answer?.count).toBe(1);
    });

    it('is null when the record does not reach back to the date', async () => {
      await sonoma();
      await meeting('b', day(-30), 'test-sonoma');
      expect(await query.getMeetingsCount('06097', day(-365), NOW)).toBeNull();
    });

    it('is null, not zero, for a county with no meetings on record', async () => {
      await sonoma();
      expect(await query.getMeetingsCount('06097', day(-365), NOW)).toBeNull();
    });

    it('is null, not zero, for a county no region covers', async () => {
      expect(await query.getMeetingsCount('06003', day(-7), NOW)).toBeNull();
    });

    it('names no source when the region declares two meetings sources', async () => {
      await sonoma({
        dataSources: [
          { url: LEGISTAR, dataType: 'meetings' },
          { url: 'https://example.com/commissions', dataType: 'meetings' },
        ],
      });
      await meeting('a', day(-400), 'test-sonoma');
      const answer = await query.getMeetingsCount('06097', day(-365), NOW);
      expect(answer?.sourceUrl).toBeNull();
    });
  });

  describe('the migration backfill', () => {
    async function regionOf(externalId: string) {
      const row = await db.meeting.findUnique({
        where: { externalId },
        select: { regionId: true },
      });
      return row?.regionId;
    }

    async function runBackfill() {
      for (const statement of backfillStatements()) {
        await db.$executeRawUnsafe(statement);
      }
    }

    it('keys rows by the longest plugin name their external id starts with', async () => {
      await plugin('test', '06');
      await plugin('test-sonoma', '06097');
      await meeting('test-sonoma-legistar-1531', day(1), null);
      await meeting('test-legistar-7', day(1), null);

      await runBackfill();

      expect(await regionOf('test-sonoma-legistar-1531')).toBe('test-sonoma');
      expect(await regionOf('test-legistar-7')).toBe('test');
    });

    it('leaves a row matching no plugin unkeyed, rather than guessing', async () => {
      await plugin('test-sonoma', '06097');
      await meeting('board-of-supervisors-9/15/2026', day(1), null);

      await runBackfill();

      expect(await regionOf('board-of-supervisors-9/15/2026')).toBeNull();
    });

    it('prefers the producing pipeline run over the id prefix', async () => {
      await plugin('test-sonoma', '06097');
      const run = await db.pipelineExecution.create({
        data: {
          regionId: 'test-state',
          sourceUrl: 'https://example.gov/meetings',
          dataType: 'meetings',
        },
      });
      await db.meeting.create({
        data: {
          externalId: 'test-sonoma-legistar-99',
          title: 't',
          body: 'Assembly',
          scheduledAt: day(1),
          pipelineExecutionId: run.id,
        },
      });

      await runBackfill();

      expect(await regionOf('test-sonoma-legistar-99')).toBe('test-state');
    });

    it('is idempotent, and never overwrites a key already set', async () => {
      await plugin('test-sonoma', '06097');
      await meeting('test-sonoma-legistar-1', day(1), null);
      await meeting('test-sonoma-legistar-2', day(1), 'already-keyed');

      await runBackfill();
      await runBackfill();

      expect(await regionOf('test-sonoma-legistar-1')).toBe('test-sonoma');
      expect(await regionOf('test-sonoma-legistar-2')).toBe('already-keyed');
    });
  });
});
