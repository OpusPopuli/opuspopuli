import { Injectable, Logger } from '@nestjs/common';
import { DbService } from '@opuspopuli/relationaldb-provider';
import type { ElectionDate } from '@opuspopuli/common';

/**
 * Writes a region's elections, with the deadlines its election calendar
 * states (#1496), into `election_dates`.
 *
 * Reading the calendar is the pipeline's: the region's config walks to each
 * election's key-dates page (`linkDiscovery`) and reads it with a static
 * manifest, and the domain mapper turns each into an `ElectionDate` with
 * calendar days, refusing a page whose table disagrees with its heading.
 * This only writes what came back, upserting on the table's own key
 * (state, day, kind, county), in one transaction: a state's calendar as
 * statewide elections, a county's under that county.
 */
@Injectable()
export class ElectionCalendarSyncService {
  private readonly logger = new Logger(ElectionCalendarSyncService.name);

  constructor(private readonly db: DbService) {}

  async write(
    elections: ElectionDate[],
    scope: { stateFips: string; fips: string | null },
  ): Promise<{ created: number; updated: number; skipped: number }> {
    const { stateFips, fips } = scope;
    const retrievedAt = new Date();
    let created = 0;
    let updated = 0;
    let skipped = 0;
    await this.db.$transaction(async (tx) => {
      for (const e of elections) {
        if (!e.sourceUrl) {
          skipped++;
          continue;
        }
        const [row] = await tx.$queryRaw<{ inserted: boolean }[]>`
          INSERT INTO election_dates (
            id, state_fips, fips, date, kind, name,
            registration_deadline, vbm_request_deadline,
            source_url, retrieved_at, updated_at
          ) VALUES (
            gen_random_uuid()::text, ${stateFips}, ${fips}, ${e.date}::date,
            ${e.kind}, ${e.name}, ${e.registrationDeadline}::date,
            ${e.vbmRequestDeadline ?? null}::date, ${e.sourceUrl},
            ${retrievedAt}, now()
          )
          ON CONFLICT (state_fips, date, kind, fips) DO UPDATE SET
            name = EXCLUDED.name,
            registration_deadline = EXCLUDED.registration_deadline,
            vbm_request_deadline = EXCLUDED.vbm_request_deadline,
            source_url = EXCLUDED.source_url,
            retrieved_at = EXCLUDED.retrieved_at,
            updated_at = now()
          RETURNING (xmax = 0) AS inserted
        `;
        if (row?.inserted) created++;
        else updated++;
      }
    });
    this.logger.log(
      `Election calendar: ${elections.length} election(s), ${created} new, ${updated} updated, ${skipped} without a source page`,
    );
    return { created, updated, skipped };
  }
}
