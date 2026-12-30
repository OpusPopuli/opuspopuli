import { Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type IORedis from 'ioredis';

/**
 * The types whose syncs of different regions may run at once (#1640). Their
 * rows are region-scoped (#1641) and nothing they do after the writes runs
 * over the whole corpus in a way two regions could fight over. Every other
 * type keeps one lock for the type: campaign finance's post-sync linkers
 * rewrite the whole finance corpus, and bills, civics and boundaries have a
 * single region anyway.
 */
export const REGION_LOCKED_TYPES: ReadonlySet<string> = new Set([
  'meetings',
  'propositions',
  'representatives',
]);

/** Redis's clock, in ms, inside a script. */
const NOW = `
local t = redis.call("TIME")
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)`;

/** Delete the key only if it still holds our token. */
const RELEASE = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
end
return 0`;

/**
 * Extend the key if it holds our token; take it back if it lapsed and nobody
 * else holds it (a stall longer than the TTL). 0 only when another holder
 * has it.
 */
const RENEW = `
local holder = redis.call("GET", KEYS[1])
if holder == ARGV[1] then
  return redis.call("PEXPIRE", KEYS[1], ARGV[2])
end
if not holder then
  redis.call("SET", KEYS[1], ARGV[1], "PX", ARGV[2])
  return 1
end
return 0`;

/**
 * One region's lock. KEYS: type, region, holders. ARGV: token, ttl, region.
 * Refused while the type-wide key is held or reserved; listed in the holders
 * set, scored by expiry, so an unscoped job can see it.
 */
const ACQUIRE_REGION = `${NOW}
if redis.call("EXISTS", KEYS[1]) == 1 then return 0 end
if not redis.call("SET", KEYS[2], ARGV[1], "PX", ARGV[2], "NX") then return 0 end
redis.call("ZADD", KEYS[3], now + tonumber(ARGV[2]), ARGV[3])
if redis.call("PTTL", KEYS[3]) < tonumber(ARGV[2]) then
  redis.call("PEXPIRE", KEYS[3], ARGV[2])
end
return 1`;

/**
 * Extend a region lock, or take it back if it lapsed and neither another
 * holder nor the type-wide key has it. KEYS/ARGV as {@link ACQUIRE_REGION}.
 */
const RENEW_REGION = `${NOW}
local holder = redis.call("GET", KEYS[2])
if holder == ARGV[1] then
  redis.call("PEXPIRE", KEYS[2], ARGV[2])
elseif not holder and redis.call("EXISTS", KEYS[1]) == 0 then
  redis.call("SET", KEYS[2], ARGV[1], "PX", ARGV[2])
else
  return 0
end
redis.call("ZADD", KEYS[3], now + tonumber(ARGV[2]), ARGV[3])
if redis.call("PTTL", KEYS[3]) < tonumber(ARGV[2]) then
  redis.call("PEXPIRE", KEYS[3], ARGV[2])
end
return 1`;

/** Release a region lock we still hold. KEYS: region, holders. ARGV: token, region. */
const RELEASE_REGION = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  redis.call("DEL", KEYS[1])
  redis.call("ZREM", KEYS[2], ARGV[2])
  return 1
end
return 0`;

/**
 * The type-wide lock of a per-region type, for a job that syncs every
 * region. KEYS: type, holders. ARGV: token, ttl, reserve ttl, reservation.
 *
 * 1 = taken. 0 = refused: another job has the type, or regions still hold
 * locks — in which case the type is reserved for us, so no new region job
 * starts while we wait, and our retry finds our own reservation. The
 * reservation names the job, stable across its attempts; the lock itself is
 * held with the attempt's own token, so a stalled attempt cannot renew or
 * release the lock its requeued retry took.
 */
const ACQUIRE_ALL = `${NOW}
local holder = redis.call("GET", KEYS[1])
if holder and holder ~= ARGV[4] then return 0 end
redis.call("ZREMRANGEBYSCORE", KEYS[2], "-inf", now)
if redis.call("ZCARD", KEYS[2]) > 0 then
  redis.call("SET", KEYS[1], ARGV[4], "PX", ARGV[3])
  return 0
end
redis.call("SET", KEYS[1], ARGV[1], "PX", ARGV[2])
return 1`;

/**
 * Renew {@link ACQUIRE_ALL}'s lock; if it lapsed, take it back only while no
 * region holds a lock. KEYS: type, holders. ARGV: token, ttl.
 */
const RENEW_ALL = `${NOW}
local holder = redis.call("GET", KEYS[1])
if holder == ARGV[1] then
  return redis.call("PEXPIRE", KEYS[1], ARGV[2])
end
if holder then return 0 end
redis.call("ZREMRANGEBYSCORE", KEYS[2], "-inf", now)
if redis.call("ZCARD", KEYS[2]) > 0 then return 0 end
redis.call("SET", KEYS[1], ARGV[1], "PX", ARGV[2])
return 1`;

export interface HeldLock {
  release(): Promise<void>;
}

/** Who is asking: the region a job syncs, and the job itself. */
export interface LockScope {
  /** The region the job syncs; absent, it syncs every region of the type. */
  regionId?: string;
  /**
   * Stable across the job's retries, so a reservation taken on one attempt
   * is recognised on the next. Names only the reservation: every attempt
   * holds the lock itself with a token of its own.
   */
  holderId?: string;
}

/** How one kind of lock is taken, kept and given back. */
interface LockShape {
  label: string;
  acquire: () => Promise<boolean>;
  renew: () => Promise<unknown>;
  release: () => Promise<unknown>;
}

/**
 * One running sync per data type — or, for {@link REGION_LOCKED_TYPES}, per
 * region and type — across every worker process (S2,
 * `docs/plans/S2-per-type-sync-jobs.md`; #1640,
 * `docs/plans/1640-per-region-sync-lock.md`).
 *
 * Two syncs of one type are unsafe where they share rows: two bills prunes
 * from different discovery snapshots delete each other's new bills, the
 * co-author/committee/vote linkers delete-then-create without a
 * transaction, two civics glossary prunes drop terms the other has not
 * finished writing, and campaign finance's linkers rewrite the whole
 * finance corpus. Concurrency 1 was what prevented all of it; with
 * concurrency 2 this does.
 *
 * A job with no `regionId` syncs every region's plugins of its type, so for
 * a per-region type it takes the type-wide key, and only once no region
 * holds a lock; region jobs are refused while it holds or reserves it.
 *
 * TTL'd keys renewed while the sync runs: a crashed holder's lock expires
 * within `ttlMs`, a live one's never does. The TTL should match the job's
 * own BullMQ lock — shorter, a stall the job survives would free the type
 * for a second sync. Compare-and-delete on release, so a holder whose lock
 * lapsed cannot delete the lock the next holder took.
 *
 * Its own keyspace, not the queue's, so a queue `obliterate` or key scan
 * does not treat it as job data. The scripts touch several keys at once, so
 * this assumes a single Redis node, not a cluster.
 */
export class DataTypeLock {
  private readonly logger = new Logger(DataTypeLock.name);

  /**
   * @param reserveMs - How long an unscoped job's reservation outlives each
   *   attempt: longer than its retry delay, so the reservation is still there
   *   when it comes back.
   */
  constructor(
    private readonly redis: IORedis,
    private readonly prefix: string,
    private readonly ttlMs: number,
    private readonly reserveMs: number = 2 * ttlMs,
  ) {}

  /** The lock, or null when another sync holds it. */
  async acquire(
    dataType: string,
    scope: LockScope = {},
  ): Promise<HeldLock | null> {
    const shape = this.shapeFor(dataType, scope);
    if (!(await shape.acquire())) return null;

    const renew = setInterval(() => {
      shape
        .renew()
        .then((kept) => {
          if (Number(kept) !== 1) {
            this.logger.warn(
              `Lost the ${shape.label} sync lock — another sync of the same ` +
                'type may now start beside this one',
            );
          }
        })
        .catch(() => undefined); // retried on the next tick
    }, this.ttlMs / 3);
    renew.unref();

    return {
      release: async () => {
        clearInterval(renew);
        await shape.release().catch(() => undefined);
      },
    };
  }

  private shapeFor(dataType: string, scope: LockScope): LockShape {
    const typeKey = `${this.prefix}:locks:region-sync:${dataType}`;
    // Per attempt, never per job: a stalled attempt and its requeued retry
    // share a job id, and a shared token would let the stalled one renew and
    // then delete the lock the retry holds.
    const token = randomUUID();
    const ttl = String(this.ttlMs);
    if (!REGION_LOCKED_TYPES.has(dataType)) {
      return {
        label: dataType,
        acquire: async () =>
          (await this.redis.set(typeKey, token, 'PX', this.ttlMs, 'NX')) ===
          'OK',
        renew: () => this.redis.eval(RENEW, 1, typeKey, token, ttl),
        release: () => this.redis.eval(RELEASE, 1, typeKey, token),
      };
    }
    const holders = `${typeKey}:regions`;
    const { regionId } = scope;
    if (!regionId) {
      const reservation = scope.holderId ? `job:${scope.holderId}` : token;
      return {
        label: `${dataType} (all regions)`,
        acquire: async () =>
          Number(
            await this.redis.eval(
              ACQUIRE_ALL,
              2,
              typeKey,
              holders,
              token,
              ttl,
              String(this.reserveMs),
              reservation,
            ),
          ) === 1,
        renew: () =>
          this.redis.eval(RENEW_ALL, 2, typeKey, holders, token, ttl),
        release: () => this.redis.eval(RELEASE, 1, typeKey, token),
      };
    }
    const regionKey = `${typeKey}:region:${regionId}`;
    const args = [typeKey, regionKey, holders, token, ttl, regionId];
    return {
      label: `${regionId} ${dataType}`,
      acquire: async () =>
        Number(await this.redis.eval(ACQUIRE_REGION, 3, ...args)) === 1,
      renew: () => this.redis.eval(RENEW_REGION, 3, ...args),
      release: () =>
        this.redis.eval(RELEASE_REGION, 2, regionKey, holders, token, regionId),
    };
  }
}
