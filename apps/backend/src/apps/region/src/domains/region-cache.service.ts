import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ICache } from '@opuspopuli/common';
import { REGION_CACHE } from './region.tokens';

/**
 * How cached results are written (#1525). JSON alone turns a `Date` into a
 * string, and the `DateTime` scalar serializes anything that isn't a `Date`
 * as null: a non-null date field then fails on every cached read, and a
 * nullable one silently goes missing.
 *
 * So each value that was a `Date` is written as `{"$date": "<ISO>"}` and
 * read back as a `Date`. Only values that were dates are tagged: a string
 * that merely looks like one (an election day, "2028-03-07") stays a
 * string.
 */
const DATE_TAG = '$date';

/**
 * The cache's format version, in both the key namespace and each entry.
 *
 * The namespace (`region:v2:`) keeps versions apart in both directions: a
 * build from before #1525 parses entries with no guard and would throw on
 * these, and these would read its date strings as strings. A rollback, or a
 * deploy mid-TTL, then simply starts each version's cache empty.
 */
export const REGION_CACHE_VERSION = 'v2';

/** Written before every entry, so an entry of any other format is a miss. */
const FORMAT = `${REGION_CACHE_VERSION}|`;

/** A result as the cache stores it, dates tagged; undefined isn't stored. */
export function encodeCached(value: unknown): string | undefined {
  const json = JSON.stringify(
    value,
    // `this` is the holder: the replacer otherwise sees the Date already
    // turned into a string by its toJSON.
    function (this: Record<string, unknown>, key: string, v: unknown) {
      const raw = this[key];
      if (!(raw instanceof Date)) return v;
      return Number.isNaN(raw.getTime())
        ? null
        : { [DATE_TAG]: raw.toISOString() };
    },
  );
  return json === undefined ? undefined : FORMAT + json;
}

/**
 * A stored entry read back, dates as `Date`s; undefined for an entry from
 * before this format, or one that doesn't parse, either of which is a miss.
 */
export function decodeCached<T>(text: string): T | undefined {
  if (!text.startsWith(FORMAT)) return undefined;
  try {
    return JSON.parse(text.slice(FORMAT.length), (_key, v: unknown) =>
      isDateTag(v) ? new Date(v[DATE_TAG]) : v,
    ) as T;
  } catch {
    return undefined;
  }
}

function isDateTag(value: unknown): value is { [DATE_TAG]: string } {
  if (typeof value !== 'object' || value === null) return false;
  const keys = Object.keys(value);
  return (
    keys.length === 1 &&
    keys[0] === DATE_TAG &&
    typeof (value as Record<string, unknown>)[DATE_TAG] === 'string'
  );
}

/** Production's region cache lifetime: four hours. */
const DEFAULT_TTL_MS = 4 * 60 * 60 * 1000;

/**
 * How long region reads are cached. `REGION_CACHE_TTL_MS` sets it, so UAT
 * can run with the cache on and see what production sees (#1525: cached
 * reads failed in production while every test and UAT ran with the cache
 * off). Unset, it's off under `NODE_ENV=test` and four hours otherwise. A
 * value that isn't a whole number of milliseconds is ignored, with a
 * warning, rather than switching the cache off or on by accident.
 */
export function regionCacheTtlMs(
  env: Record<string, string | undefined>,
  warn: (message: string) => void = () => undefined,
): number {
  const configured = env.REGION_CACHE_TTL_MS;
  if (configured !== undefined && configured !== '') {
    if (/^\d+$/.test(configured)) return Number(configured);
    warn(
      `REGION_CACHE_TTL_MS="${configured}" isn't a whole number of milliseconds; using the default`,
    );
  }
  return env.NODE_ENV === 'test' ? 0 : DEFAULT_TTL_MS;
}

@Injectable()
export class RegionCacheService {
  private readonly logger = new Logger(RegionCacheService.name, {
    timestamp: true,
  });

  constructor(@Inject(REGION_CACHE) private readonly cache: ICache<string>) {}

  async cachedQuery<T>(key: string, queryFn: () => Promise<T>): Promise<T> {
    const cached = await this.cache.get(key);
    if (cached) {
      const decoded = decodeCached<T>(cached);
      if (decoded !== undefined) return decoded;
    }
    const result = await queryFn();
    const encoded = encodeCached(result);
    if (encoded !== undefined) await this.cache.set(key, encoded);
    return result;
  }

  async invalidateCache(prefix: string): Promise<void> {
    const allKeys = await this.cache.keys();
    const matching = allKeys.filter((k) => k.startsWith(prefix));
    for (const k of matching) {
      await this.cache.delete(k);
    }
    if (matching.length > 0) {
      this.logger.log(
        `Invalidated ${matching.length} cache key(s) with prefix "${prefix}"`,
      );
    }
  }

  async destroy(): Promise<void> {
    await this.cache.destroy();
  }
}
