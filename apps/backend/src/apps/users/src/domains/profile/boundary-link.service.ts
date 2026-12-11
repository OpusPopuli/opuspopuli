import { Injectable, Logger } from '@nestjs/common';
import { Interval, Timeout } from '@nestjs/schedule';
import { DbService } from '@opuspopuli/relationaldb-provider';

/**
 * One transaction-scoped advisory lock over readers' district links, taken
 * by this job and by address resolution (which deletes an address's links
 * and writes new ones): so the job never runs between the two, where it
 * would collide with the new links or link a point the address just left.
 */
export const ADDRESS_LINKS_LOCK = 1_494_001;

/** Hourly: a map loaded since the last run is linked within the hour. */
const LINK_EVERY_MS = 60 * 60 * 1000;
/** Once soon after boot, so a deploy that loads a map doesn't wait an hour. */
const FIRST_LINK_AFTER_MS = 5 * 60 * 1000;

/**
 * Links readers' addresses to the districts of a map loaded after they were
 * resolved (#1494).
 *
 * A redistricting's map loads beside the one it replaces, each with the days
 * it is in effect. Resolving an address stores the districts of every map,
 * and reads keep the ones in effect, so a reader moves to their new district
 * on its day. An address resolved before the new map loaded holds only the
 * old map's districts; this adds the new map's, from the address's own
 * stored point.
 *
 * Only named maps (vintage <> ''), only addresses already resolved, and
 * only what is missing: idempotent, and done entirely in the database —
 * no address, point or district leaves it, and none is logged.
 */
@Injectable()
export class BoundaryLinkService {
  private readonly logger = new Logger(BoundaryLinkService.name);

  constructor(private readonly db: DbService) {}

  @Timeout(FIRST_LINK_AFTER_MS)
  async linkAfterBoot(): Promise<void> {
    await this.linkSafely();
  }

  @Interval(LINK_EVERY_MS)
  async linkHourly(): Promise<void> {
    await this.linkSafely();
  }

  /** Never throws: a failed run is logged and the next one tries again. */
  private async linkSafely(): Promise<void> {
    try {
      const linked = await this.linkNewMaps();
      if (linked > 0) {
        this.logger.log(
          `Linked ${linked} address-district pair(s) from newly loaded maps.`,
        );
      }
    } catch (error) {
      this.logger.warn(
        `Linking newly loaded maps failed: ${(error as Error).message}`,
      );
    }
  }

  /** The links added: each resolved address to every named-map district holding it. */
  async linkNewMaps(): Promise<number> {
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ADDRESS_LINKS_LOCK})`;
      return tx.$executeRaw`
      INSERT INTO user_jurisdictions
        (id, user_id, user_address_id, jurisdiction_id, resolved_by, resolved_at)
      SELECT gen_random_uuid()::text, a.user_id, a.id, j.id, 'postgis', now()
        FROM user_addresses a
        JOIN jurisdictions j
          ON j.vintage <> ''
         AND j.boundary IS NOT NULL
         AND j.boundary && a.point
         AND ST_Contains(j.boundary::geometry, a.point::geometry)
       WHERE a.point IS NOT NULL
         AND EXISTS (
           SELECT 1 FROM user_jurisdictions u WHERE u.user_address_id = a.id
         )
      ON CONFLICT (user_address_id, jurisdiction_id) DO NOTHING
    `;
    });
  }
}
