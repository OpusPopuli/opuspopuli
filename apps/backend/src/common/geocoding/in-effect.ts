import { Prisma } from '@opuspopuli/relationaldb-provider';

/**
 * Which jurisdiction rows are in effect on a day (#1494).
 *
 * A redistricting keeps the same districts under a new map, and both maps
 * are loaded: the 119th congressional map until 2027-01-03, AB 604's from
 * then. Resolving an address stores the districts of every map; whatever
 * reads them keeps only the ones in effect, so a reader moves to their new
 * district on the day, with no deploy and no re-resolution.
 *
 * By UTC calendar day: a map takes effect at the start of its first day in
 * UTC. Members take office at noon Eastern, so the switch lands hours before
 * the swearing-in, never after it; a date can't say more than that.
 *
 * A row with neither date (every map with one vintage) is always in effect.
 */

/** The UTC calendar day of a moment, as a date at midnight UTC. */
export function utcDay(on: Date = new Date()): Date {
  return new Date(
    Date.UTC(on.getUTCFullYear(), on.getUTCMonth(), on.getUTCDate()),
  );
}

/** A Prisma filter for jurisdictions in effect on a day. */
export function inEffectWhere(
  on: Date = new Date(),
): Prisma.JurisdictionWhereInput {
  const day = utcDay(on);
  return {
    AND: [
      { OR: [{ validFrom: null }, { validFrom: { lte: day } }] },
      { OR: [{ validUntil: null }, { validUntil: { gt: day } }] },
    ],
  };
}

/**
 * The same, as SQL on a jurisdictions alias (e.g. `j`). The alias is a
 * literal from our own code, never input: it is spliced as raw SQL.
 */
export function inEffectSql(alias: string, on: Date = new Date()): Prisma.Sql {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) {
    throw new Error(`inEffectSql: not an alias: ${alias}`);
  }
  const day = utcDay(on).toISOString().slice(0, 10);
  const a = Prisma.raw(alias);
  return Prisma.sql`(${a}.valid_from IS NULL OR ${a}.valid_from <= ${day}::date)
    AND (${a}.valid_until IS NULL OR ${a}.valid_until > ${day}::date)`;
}
