/**
 * The legislative work one region's representatives sync is responsible for
 * (#1596).
 *
 * Committees carry no region: a committee is keyed by its chamber, and the
 * Senate's have no members on record at all (no senator's roster lists
 * committees), so neither a region column nor membership can say whose they
 * are. The chamber can. A region's committees are the committees of the
 * chambers its own representatives sit in: the state's Assembly and Senate
 * reps make every legislative committee the state sync's work, and a county
 * whose supervisors sit on a Board of Supervisors has none.
 *
 * Without this, every county sync linked, described and summarised the
 * state's committees — Napa's first sync, with no supervisors found, sat
 * behind 24 committee descriptions waiting on the model.
 *
 * Left out, the scope is everything: the one-off scripts relink and
 * regenerate the whole table, as they always have.
 */
export interface CommitteeScope {
  regionId: string;
  /** Chambers held by the region's current representatives. */
  chambers: readonly string[];
}

/** Prisma `where` fragment: the committees of the scope's chambers. */
export function committeesOf(scope: CommitteeScope | undefined): {
  chamber?: { in: string[] };
} {
  return scope ? { chamber: { in: [...scope.chambers] } } : {};
}

/** Prisma `where` fragment: the scope region's representatives. */
export function representativesOf(scope: CommitteeScope | undefined): {
  regionId?: string;
} {
  return scope ? { regionId: scope.regionId } : {};
}
