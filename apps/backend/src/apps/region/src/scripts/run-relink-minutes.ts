/**
 * One-off: re-run the legislative-action linker over every active
 * Minutes row in the database. Useful after the linker is improved —
 * regenerates LegislativeAction rows from the already-stored
 * `rawText` without re-fetching the source PDFs.
 *
 * Idempotent (existing actions for each Minutes are deleted before
 * re-insert), so running it twice in a row is a no-op on the second
 * pass.
 *
 * Doubles as the backfill path for new linker columns. After deploying
 * the LegislativeAction.billId migration (opuspopuli#666), run this to
 * populate `billId` on historical actions — the migration leaves the
 * column NULL on existing rows and only new linker passes write to it.
 *
 * Usage (assumes the region container is running):
 *   docker compose -f docker-compose-uat.yml exec region \
 *     node dist/src/apps/region/apps/region/src/scripts/run-relink-minutes.js
 */

import { NestFactory } from '@nestjs/core';
import { installStructuredLogger } from '../../../../common/logging/logging-config';
import { installCrawlerIdentity } from '@opuspopuli/common';
import { Logger } from '@nestjs/common';
import { AppModule } from '../app.module';
import { LegislativeActionLinkerService } from '../domains/legislative-action-linker.service';

async function main(): Promise<void> {
  installStructuredLogger('run-relink-minutes');
  // Every outbound request names us, so a site can tell who we are (#1601).
  installCrawlerIdentity();
  const logger = new Logger('run-relink-minutes');
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['log', 'warn', 'error'],
  });
  try {
    const linker = app.get(LegislativeActionLinkerService, { strict: false });
    logger.log('Re-linking all active Minutes…');
    const result = await linker.relinkAll();
    logger.log(
      `Done. minutesProcessed=${result.minutesProcessed} actionsCreated=${result.actionsCreated}`,
    );
  } finally {
    await app.close();
  }
}

main().catch((err) => {
  console.error('Relink failed:', err);
  process.exit(1);
});
