/**
 * Two maps of the same districts, switched by date (#1494).
 *
 * Against a real `postgres_test`: the 119th congressional map is in effect
 * until 2027-01-03, AB 604's from then. Both load side by side under the
 * same OCD id; a point holds a district of each; what a reader is shown is
 * the one in effect on the day.
 */

import { DbService } from '@opuspopuli/relationaldb-provider';
import { jurisdictionIdsAtPoint } from '../../../src/common/geocoding/jurisdictions-at-point';
import {
  inEffectSql,
  inEffectWhere,
} from '../../../src/common/geocoding/in-effect';
import { BoundaryLinkService } from '../../../src/apps/users/src/domains/profile/boundary-link.service';
import { RegionQueryService } from '../../../src/apps/region/src/domains/region-query.service';
import { RegionCacheService } from '../../../src/apps/region/src/domains/region-cache.service';
import {
  cleanDatabase,
  createAddress,
  createUser,
  disconnectDatabase,
  getDbService,
} from '../utils';

const OCD = 'ocd-division/country:us/state:zz/cd:1';
/** A point both maps' district 1 holds, and their two squares around it. */
const POINT = { lat: 0.5, lng: 0.5 };
const OLD_MAP = 'MULTIPOLYGON(((0 0, 1 0, 1 1, 0 1, 0 0)))';
const NEW_MAP = 'MULTIPOLYGON(((0.2 0.2, 2 0.2, 2 2, 0.2 2, 0.2 0.2)))';

const day = (iso: string) => new Date(`${iso}T12:00:00Z`);

describe('Jurisdiction vintages (#1494, real DB)', () => {
  let db: DbService;
  let oldId: string;
  let newId: string;

  beforeAll(async () => {
    db = await getDbService();
  });

  beforeEach(async () => {
    await cleanDatabase();
    const old = await db.jurisdiction.create({
      data: {
        name: 'Congressional District 1',
        type: 'CONGRESSIONAL_DISTRICT',
        level: 'FEDERAL',
        stateCode: 'ZZ',
        ocdId: OCD,
        fipsCode: 'cd-9901',
        validUntil: new Date('2027-01-03T00:00:00Z'),
      },
    });
    const ab604 = await db.jurisdiction.create({
      data: {
        name: 'Congressional District 1',
        type: 'CONGRESSIONAL_DISTRICT',
        level: 'FEDERAL',
        stateCode: 'ZZ',
        ocdId: OCD,
        fipsCode: 'ab604-cd-1',
        vintage: 'ab-604',
        validFrom: new Date('2027-01-03T00:00:00Z'),
      },
    });
    oldId = old.id;
    newId = ab604.id;
    for (const [id, wkt] of [
      [oldId, OLD_MAP],
      [newId, NEW_MAP],
    ]) {
      await db.$executeRaw`
        UPDATE jurisdictions SET boundary = ST_GeomFromText(${wkt}, 4326)::geography
         WHERE id = ${id}
      `;
    }
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  afterAll(async () => {
    await disconnectDatabase();
  });

  it('keeps one OCD id per map, and refuses a second row of the same map', async () => {
    await expect(
      db.jurisdiction.create({
        data: {
          name: 'Duplicate',
          type: 'CONGRESSIONAL_DISTRICT',
          level: 'FEDERAL',
          stateCode: 'ZZ',
          ocdId: OCD,
          vintage: 'ab-604',
        },
      }),
    ).rejects.toThrow();
  });

  it('refuses a map that ends before it starts', async () => {
    await expect(
      db.$executeRaw`
        UPDATE jurisdictions SET valid_from = '2027-02-01', valid_until = '2027-01-01'
         WHERE id = ${newId}
      `,
    ).rejects.toThrow(/jurisdictions_validity_order/);
  });

  it("places a point in both maps' district, and keeps the one in effect on the day", async () => {
    const both = await jurisdictionIdsAtPoint(db, POINT.lat, POINT.lng);
    expect(both.sort()).toEqual([oldId, newId].sort());

    const inEffect = async (on: Date) =>
      (
        await db.jurisdiction.findMany({
          where: { id: { in: both }, ...inEffectWhere(on) },
          select: { id: true },
        })
      ).map((j) => j.id);

    expect(await inEffect(day('2027-01-02'))).toEqual([oldId]);
    expect(await inEffect(day('2027-01-03'))).toEqual([newId]);
  });

  it('says the same in SQL', async () => {
    const inEffect = (on: Date) =>
      db.$queryRaw<{ id: string }[]>`
        SELECT j.id FROM jurisdictions j WHERE ${inEffectSql('j', on)}
      `;
    expect((await inEffect(day('2026-12-31'))).map((r) => r.id)).toEqual([
      oldId,
    ]);
    expect((await inEffect(day('2027-06-01'))).map((r) => r.id)).toEqual([
      newId,
    ]);
  });

  describe('a reader resolved before the new map loaded', () => {
    let userId: string;

    beforeEach(async () => {
      const user = await createUser();
      userId = user.id;
      const address = await createAddress({ userId });
      await db.$executeRaw`
        UPDATE user_addresses
           SET point = ST_SetSRID(ST_MakePoint(${POINT.lng}, ${POINT.lat}), 4326)::geography
         WHERE id = ${address.id}
      `;
      // Resolved then: linked to the old map's district only.
      await db.userJurisdiction.create({
        data: {
          userId,
          userAddressId: address.id,
          jurisdictionId: oldId,
          resolvedBy: 'postgis',
        },
      });
    });

    it('is linked to the new map, once, from their stored point', async () => {
      const link = new BoundaryLinkService(db);

      expect(await link.linkNewMaps()).toBe(1);
      expect(await link.linkNewMaps()).toBe(0);
      const linked = await db.userJurisdiction.findMany({
        where: { userId },
        select: { jurisdictionId: true },
      });
      expect(linked.map((l) => l.jurisdictionId).sort()).toEqual(
        [oldId, newId].sort(),
      );
    });

    it('sees their old district until the day, and their new one from it', async () => {
      await new BoundaryLinkService(db).linkNewMaps();
      const query = new RegionQueryService(
        db,
        new RegionCacheService({
          get: () => undefined,
          set: () => undefined,
          has: () => false,
          delete: () => false,
          keys: () => [],
          clear: () => undefined,
          size: 0,
          destroy: () => undefined,
        } as never),
      );
      const seen = async () =>
        (await query.getJurisdictionsForUser(userId)).map(
          (r) => r.jurisdictionId,
        );

      // Only the clock is faked: the database driver's timers stay real.
      jest.useFakeTimers({
        now: day('2027-01-02'),
        doNotFake: [
          'nextTick',
          'setImmediate',
          'setTimeout',
          'setInterval',
          'clearTimeout',
          'clearInterval',
          'queueMicrotask',
          'hrtime',
          'performance',
        ],
      });
      expect(await seen()).toEqual([oldId]);
      jest.setSystemTime(day('2027-01-03'));
      expect(await seen()).toEqual([newId]);
    });
  });
});
