/**
 * How many hours a cadence's syncs spread over when
 * `REGION_SYNC_CRON_WINDOW_HOURS` is unset (#1640): a 2 AM cadence runs
 * somewhere in 02:00–05:59.
 */
export const DEFAULT_CRON_WINDOW_HOURS = 4;

/**
 * The configured window, in whole hours from 1 to 24; the default for
 * anything else (`raw` is returned as `valid: false` so the caller can say so).
 */
export function cronWindowHours(raw: string | undefined): {
  hours: number;
  valid: boolean;
} {
  if (raw === undefined || raw === '') {
    return { hours: DEFAULT_CRON_WINDOW_HOURS, valid: true };
  }
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 24
    ? { hours: n, valid: true }
    : { hours: DEFAULT_CRON_WINDOW_HOURS, valid: false };
}

/** FNV-1a, 32-bit: a stable spread for short seeds, unlike a character sum. */
function fnv1a(seed: string): number {
  let hash = 0x811c9dc5;
  for (const char of seed) {
    hash ^= char.codePointAt(0)!;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

/**
 * Deterministically offsets a cron expression by a hash of the seed string,
 * so per-source jobs don't all fire at once: the minute anywhere in the hour,
 * and the hour anywhere in `windowHours` from the cadence's own (#1640).
 *
 * The window stops at midnight, so a cadence pinned to a day keeps its day.
 * An hour field that is not a single number (`*`, a list, a step) is left as
 * it is; only the minute moves.
 *
 * Example: staggeredCron('0 2 * * *', 'california-meetings', 4) → '17 4 * * *'
 */
export function staggeredCron(
  baseCron: string,
  seed: string,
  windowHours = 1,
): string {
  const hash = fnv1a(seed);
  const parts = baseCron.split(' ');
  parts[0] = String(hash % 60);
  if (/^\d+$/.test(parts[1] ?? '')) {
    const base = Number(parts[1]);
    const span = Math.min(windowHours, 24 - base);
    if (span > 1) parts[1] = String(base + (Math.floor(hash / 60) % span));
  }
  return parts.join(' ');
}
