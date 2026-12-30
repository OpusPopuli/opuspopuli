import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import {
  QueueService,
  REGION_SYNC_QUEUE,
  TRIGGER_SOURCE,
} from '@opuspopuli/queue-provider';
import type {
  RegionSyncJobData,
  SchedulerInfo,
} from '@opuspopuli/queue-provider';
import { PipelineJobService } from 'src/apps/region/src/domains/pipeline-job.service';
import { RegionDomainService } from 'src/apps/region/src/domains/region.service';
import { format } from 'date-fns';
import { cronWindowHours, staggeredCron } from './cadence.utils';

const DAILY_CRON = '0 2 * * *';

/** Daily at 00:15 UTC: redraw the shapes if a map has taken effect (#1494). */
export const BOUNDARIES_REDRAW_CRON = '15 0 * * *';

/**
 * How often the worker re-reads the enabled plugins and brings its
 * schedulers in line (#1639). Enabling a county is a database write made by
 * the region service, a different process, so the worker has to look.
 */
export const SCHEDULER_RECONCILE_MS = 5 * 60_000;

/** One scheduler the enabled plugins call for. */
interface DesiredScheduler {
  key: string;
  cron: string;
  data: Partial<RegionSyncJobData>;
  /** The region whose source asked for it; unset for the shared jobs. */
  regionId?: string;
}

/** A region's sources, as `getPluginDataSourceConfigs` returns them. */
type SourceConfigs = Awaited<
  ReturnType<RegionDomainService['getPluginDataSourceConfigs']>
>;

/**
 * The schedulers for one source: its sync cadence, and for bills the weekly
 * status-scan backstop (#689).
 */
function sourceSchedulers(
  regionId: string,
  source: SourceConfigs[number]['sources'][number],
): DesiredScheduler[] {
  // A source with no `syncCadence` used to be SKIPPED, so a plugin whose
  // config declared none registered nothing at all. Sonoma shipped enabled
  // with four sources and zero cadences and therefore never synced,
  // silently, until someone ran the mutation by hand (#1184). A configured
  // source that never runs is not a choice anyone makes, so default it;
  // `staggeredCron` spreads the load, so many defaults do not stampede.
  // `||` not `??`, deliberately: `""` is reachable from JSON config and is
  // not a valid pattern.
  const cadence = source.syncCadence || DAILY_CRON;
  // The hour moves too, within the window (#1640): every county's 2 AM
  // meetings sync in one hour was a queue of them, not a schedule.
  const { hours } = cronWindowHours(process.env.REGION_SYNC_CRON_WINDOW_HOURS);
  const schedulers: DesiredScheduler[] = [
    {
      key: `${regionId}-${source.dataType}-cron`,
      cron: staggeredCron(cadence, `${regionId}-${source.dataType}`, hours),
      data: {
        triggerSource: TRIGGER_SOURCE.CRON,
        regionId,
        dataTypes: [source.dataType as string],
      },
      regionId,
    },
  ];
  if (source.statusScanCadence && source.dataType === 'bills') {
    schedulers.push({
      key: `${regionId}-bills-status-scan-cron`,
      cron: staggeredCron(
        source.statusScanCadence,
        `${regionId}-bills-status-scan`,
        hours,
      ),
      data: {
        triggerSource: TRIGGER_SOURCE.CRON,
        regionId,
        dataTypes: ['bills'],
        forceStatusRecheck: true,
      },
      regionId,
    });
  }
  return schedulers;
}

/**
 * Every scheduler the enabled plugins call for. With no sources at all, one
 * blanket daily job. This used to key off "no source declares a cadence",
 * which was the #1184 trap: one region declaring cadences suppressed the
 * fallback for every other region. Now that a missing cadence is defaulted,
 * the per-source path covers every config that has sources.
 */
function desiredSchedulers(configs: SourceConfigs): DesiredScheduler[] {
  // One per key; where sources share one, the last declared wins.
  const perSource = Array.from(
    schedulersByKey(configs).values(),
    (sharing) => sharing.at(-1) as DesiredScheduler,
  );
  if (perSource.length === 0) {
    return [
      {
        key: 'daily-cron',
        cron: DAILY_CRON,
        data: { triggerSource: TRIGGER_SOURCE.CRON },
      },
    ];
  }
  // The maps in effect change by date (#1494): a redistricting's map takes
  // over on its day. A daily, unforced boundaries job redraws the shapes
  // when they have, and otherwise finds the build current and does nothing.
  // Just after the UTC day turns, the day the switch is by.
  return [
    ...perSource,
    {
      key: 'boundaries-redraw-cron',
      cron: BOUNDARIES_REDRAW_CRON,
      data: { triggerSource: TRIGGER_SOURCE.CRON, dataTypes: ['boundaries'] },
    },
  ];
}

/**
 * The per-source schedulers grouped by key. A key is region + data type, and
 * a region often has several sources of one type (California declares ten
 * bills sources), so several sources share one scheduler. Its job syncs
 * every source of that type. Grouped in declaration order.
 */
function schedulersByKey(
  configs: SourceConfigs,
): Map<string, DesiredScheduler[]> {
  const byKey = new Map<string, DesiredScheduler[]>();
  for (const { regionId, sources } of configs) {
    for (const scheduler of sources.flatMap((source) =>
      sourceSchedulers(regionId, source),
    )) {
      byKey.set(scheduler.key, [
        ...(byKey.get(scheduler.key) ?? []),
        scheduler,
      ]);
    }
  }
  return byKey;
}

/** The desired set, independent of the order the rows were read in. */
function fingerprintOf(desired: DesiredScheduler[]): string {
  return JSON.stringify(
    [...desired].sort((a, b) => a.key.localeCompare(b.key)),
  );
}

@Injectable()
export class RegionSyncScheduler
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(RegionSyncScheduler.name, {
    timestamp: true,
  });

  /** The desired set last applied in full; a reconcile that matches it and Redis does nothing. */
  private applied?: string;
  private reconciling = false;
  private reconcileTimer?: NodeJS.Timeout;

  constructor(
    private readonly queueService: QueueService,
    private readonly pipelineJobService: PipelineJobService,
    private readonly regionService: RegionDomainService,
  ) {}

  async onApplicationBootstrap() {
    const cronEnabled = process.env.REGION_SYNC_CRON_ENABLED !== 'false';
    const runOnStartup = process.env.REGION_SYNC_RUN_ON_STARTUP === 'true';

    if (cronEnabled) {
      const window = process.env.REGION_SYNC_CRON_WINDOW_HOURS;
      const { hours, valid } = cronWindowHours(window);
      if (!valid) {
        this.logger.warn(
          `Ignoring REGION_SYNC_CRON_WINDOW_HOURS="${window}" (a whole number ` +
            `of hours, 1–24); spreading syncs over ${hours}`,
        );
      }
      await this.reconcileSchedulers();
      this.scheduleReconcile();
    } else {
      this.logger.log(
        'REGION_SYNC_CRON_ENABLED=false — skipping scheduler registration',
      );
    }

    if (runOnStartup) {
      await this.enqueueStartupJob();
    }
  }

  onModuleDestroy(): void {
    if (this.reconcileTimer) clearInterval(this.reconcileTimer);
    this.reconcileTimer = undefined;
  }

  /**
   * Bring the region-sync schedulers in line with the enabled plugins.
   *
   * Runs at boot and every {@link SCHEDULER_RECONCILE_MS}, so a county
   * enabled at runtime gets its cron without a worker restart (#1639). Does
   * nothing when the desired set is the one last applied and Redis still
   * holds exactly it; otherwise upserts every desired scheduler and removes
   * the ones no plugin calls for. A failure leaves the set unapplied, so the
   * next run tries again. Never throws.
   */
  async reconcileSchedulers(): Promise<void> {
    if (this.reconciling) {
      this.logger.debug('Scheduler reconcile still running; skipping this one');
      return;
    }
    this.reconciling = true;
    try {
      const configs = await this.regionService.getPluginDataSourceConfigs();
      const desired = desiredSchedulers(configs);
      const existing =
        await this.queueService.listSchedulers(REGION_SYNC_QUEUE);
      const fingerprint = fingerprintOf(desired);
      if (fingerprint === this.applied && matches(desired, existing)) return;

      this.warnDefaultedCadences(configs);
      this.warnSharedCadences(configs);
      const failed = await this.upsertAll(desired);
      this.warnUnscheduledRegions(configs, desired, failed);
      await this.removeStale(
        existing.map(({ id }) => id),
        new Set(desired.map(({ key }) => key)),
      );
      this.applied = failed.size === 0 ? fingerprint : undefined;
    } catch (err) {
      this.applied = undefined;
      this.logger.warn(
        `Scheduler reconcile failed; retrying in ` +
          `${SCHEDULER_RECONCILE_MS / 60_000} min: ${(err as Error).message}`,
      );
    } finally {
      this.reconciling = false;
    }
  }

  /** Unref'd so it never holds the process open. */
  private scheduleReconcile(): void {
    if (this.reconcileTimer) return;
    this.reconcileTimer = setInterval(() => {
      this.reconcileSchedulers().catch((error: Error) =>
        this.logger.warn(`Scheduler reconcile failed: ${error.message}`),
      );
    }, SCHEDULER_RECONCILE_MS);
    this.reconcileTimer.unref();
  }

  /**
   * Upsert each scheduler on its own, so one failure does not stop the
   * rest. Returns the keys that failed.
   */
  private async upsertAll(desired: DesiredScheduler[]): Promise<Set<string>> {
    const failed = new Set<string>();
    for (const { key, cron, data } of desired) {
      try {
        await this.queueService.upsertScheduler(
          REGION_SYNC_QUEUE,
          key,
          cron,
          data,
        );
        this.logger.log(`Registered scheduler ${key} (${cron})`);
      } catch (err) {
        failed.add(key);
        this.logger.warn(
          `Failed to register scheduler ${key}: ${(err as Error).message}`,
        );
      }
    }
    return failed;
  }

  /**
   * Remove the schedulers no enabled plugin calls for. Judged against the
   * desired set, not the upserts that succeeded: a scheduler whose upsert
   * failed is still wanted, and its existing copy keeps it syncing until the
   * next reconcile succeeds (#1639).
   */
  private async removeStale(
    existingKeys: string[],
    wanted: Set<string>,
  ): Promise<void> {
    for (const key of existingKeys.filter((id) => !wanted.has(id))) {
      await this.queueService.removeScheduler(REGION_SYNC_QUEUE, key);
      this.logger.log(`Removed stale scheduler ${key}`);
    }
  }

  private warnDefaultedCadences(configs: SourceConfigs): void {
    for (const { regionId, sources } of configs) {
      for (const source of sources.filter((s) => !s.syncCadence)) {
        this.logger.warn(
          `${regionId}/${source.dataType} declares no syncCadence — ` +
            `defaulting to ${DAILY_CRON}. Set one in the region config to ` +
            `choose its own schedule.`,
        );
      }
    }
  }

  /**
   * Sources sharing a scheduler that declare different cadences get one of
   * them: the last declared, as before (#1639 keeps that). Say which, so a
   * cadence that never takes effect is visible in the config.
   */
  private warnSharedCadences(configs: SourceConfigs): void {
    for (const [key, sharing] of schedulersByKey(configs)) {
      const crons = new Set(sharing.map(({ cron }) => cron));
      if (crons.size > 1) {
        this.logger.warn(
          `${sharing.length} sources share scheduler ${key} with ` +
            `${crons.size} different cadences; using the last declared ` +
            `(${sharing.at(-1)?.cron}).`,
        );
      }
    }
  }

  /**
   * A region with sources and no scheduler in place never syncs on its own,
   * which is the whole failure mode of #1184 and went unnoticed until a
   * production incident. Say so.
   */
  private warnUnscheduledRegions(
    configs: SourceConfigs,
    desired: DesiredScheduler[],
    failed: Set<string>,
  ): void {
    for (const { regionId, sources } of configs) {
      const placed = desired.some(
        (s) => s.regionId === regionId && !failed.has(s.key),
      );
      if (sources.length > 0 && !placed) {
        this.logger.warn(
          `${regionId} has ${sources.length} data source(s) but registered ` +
            `NO schedulers — it will not sync on its own until a reconcile succeeds.`,
        );
      }
    }
  }

  private async enqueueStartupJob() {
    const yyyymmdd = format(new Date(), 'yyyyMMdd');
    const jobId = `startup-${yyyymmdd}`;

    const row = await this.pipelineJobService.create({
      bullmqJobId: jobId,
      triggerSource: TRIGGER_SOURCE.STARTUP,
    });

    const data: RegionSyncJobData = {
      pipelineJobId: row.id,
      triggerSource: TRIGGER_SOURCE.STARTUP,
    };

    await this.queueService.enqueue(REGION_SYNC_QUEUE, data, { jobId });
    this.logger.log(`Enqueued startup region-sync job (jobId=${jobId})`);
  }
}

/** Whether Redis holds exactly the desired schedulers, with their patterns. */
function matches(
  desired: DesiredScheduler[],
  existing: SchedulerInfo[],
): boolean {
  const held = new Map(existing.map(({ id, pattern }) => [id, pattern]));
  return (
    held.size === desired.length &&
    desired.every(({ key, cron }) => held.get(key) === cron)
  );
}
