import {
  DataType,
  type DataSourceConfig,
  type InitiativeDenominator,
  type SignatureRounding,
} from '@opuspopuli/common';

/**
 * A region's initiative rules, read from its configuration (#1559).
 *
 * The share of the vote a petition needs, how it rounds, and the law that
 * sets it are the region's: another state's county initiative differs in
 * each. They are declared on the county-threshold source that supplies the
 * vote totals (`xlsx.sumAllValueColumns`) — its `legalBasis` for the county
 * rule, its `statewideInitiative` for the state's — so the platform's code
 * holds no region's law and a rule is never shown apart from its citation.
 *
 * A rule that is missing or malformed reads as none: no requirement is
 * computed rather than one guessed.
 */

export interface CountyInitiativeRule {
  readonly citation: string;
  readonly url: string;
  readonly share: number;
  readonly specialElectionShare: number | null;
  readonly rounding: SignatureRounding;
  readonly denominator: InitiativeDenominator;
}

export interface StatewideInitiativeRule {
  readonly citation: string;
  readonly url: string;
  readonly statuteShare: number;
  readonly amendmentShare: number;
  readonly rounding: SignatureRounding;
  /** The county rule's: the same vote totals, summed. */
  readonly denominator: InitiativeDenominator;
}

const DENOMINATORS: readonly InitiativeDenominator[] = [
  'governor_votes',
  'registered_voters',
  'votes_cast',
];

/** A share of the vote, strictly between none and all of it. */
function shareOf(value: unknown): number | null {
  return typeof value === 'number' &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= 1
    ? value
    : null;
}

function roundingOf(value: unknown): SignatureRounding {
  return value === 'nearest' ? 'nearest' : 'up';
}

/** Only a link the reader can safely follow, as the regions schema requires. */
function lawOf(
  citation: unknown,
  url: unknown,
): { citation: string; url: string } | null {
  if (typeof citation !== 'string' || typeof url !== 'string') return null;
  const c = citation.trim();
  const u = url.trim();
  return c && u.startsWith('https://') ? { citation: c, url: u } : null;
}

/** The county-threshold source that supplies the vote totals, if any. */
export function votesSourceOf(config: unknown): DataSourceConfig | null {
  const sources = (config as { dataSources?: unknown } | null)?.dataSources;
  if (!Array.isArray(sources)) return null;
  return (
    (sources as DataSourceConfig[]).find(
      (s) =>
        s?.dataType === DataType.COUNTY_THRESHOLDS &&
        s.bulk?.xlsx?.sumAllValueColumns !== undefined,
    ) ?? null
  );
}

/** A region config's county initiative rule, or null. */
export function countyRuleOf(config: unknown): CountyInitiativeRule | null {
  const basis = votesSourceOf(config)?.legalBasis;
  if (!basis) return null;
  const law = lawOf(basis.citation, basis.url);
  const share = shareOf(basis.share);
  const denominator = DENOMINATORS.find((d) => d === basis.denominator);
  if (!law || share === null || !denominator) return null;
  const special = shareOf(basis.specialElectionShare);
  return {
    ...law,
    share,
    // A stronger tier below the rule itself is no tier: dropped, not shown.
    specialElectionShare: special !== null && special > share ? special : null,
    rounding: roundingOf(basis.rounding),
    denominator,
  };
}

/**
 * A region config's statewide initiative rule, or null. It shares the
 * county rule's denominator, so it needs that rule too.
 */
export function statewideRuleOf(
  config: unknown,
): StatewideInitiativeRule | null {
  const source = votesSourceOf(config);
  const rule = source?.statewideInitiative;
  const county = countyRuleOf(config);
  if (!rule || !county) return null;
  const law = lawOf(rule.citation, rule.url);
  const statuteShare = shareOf(rule.statuteShare);
  const amendmentShare = shareOf(rule.amendmentShare);
  if (!law || statuteShare === null || amendmentShare === null) return null;
  return {
    ...law,
    statuteShare,
    amendmentShare,
    rounding: roundingOf(rule.rounding),
    denominator: county.denominator,
  };
}

/** Shares are applied in integer millionths. */
const SCALE = 1_000_000;

/**
 * The signatures a share of a vote total requires. In integer millionths,
 * because in floating point 100 × 0.07 is 7.000000000000001, which rounds up
 * to a signature the law does not ask for. (No such case arises at 10%, the
 * share the county figures were computed with before #1559.)
 */
export function signaturesFor(
  votes: number,
  share: number,
  rounding: SignatureRounding,
): number {
  const scaled = votes * Math.round(share * SCALE);
  return rounding === 'nearest'
    ? Math.round(scaled / SCALE)
    : Math.ceil(scaled / SCALE);
}

/** A county's state, by the first two digits of its FIPS code. */
export function stateOfCounty(fips: string): string {
  return fips.slice(0, 2);
}

/** The region-plugin table, as the rule lookups need it. */
export interface RegionPluginReader {
  regionPlugin: {
    findMany(args: {
      where: { fipsCode: { in: string[] }; enabled: true };
      select: { fipsCode: true; config: true };
    }): Promise<{ fipsCode: string | null; config: unknown }[]>;
  };
}

/**
 * The enabled state regions' configs, by state FIPS code. A county's rule is
 * its state's: the state config carries the vote-total source.
 */
export async function stateConfigs(
  db: RegionPluginReader,
  states: readonly string[],
): Promise<Map<string, unknown>> {
  if (states.length === 0) return new Map();
  const plugins = await db.regionPlugin.findMany({
    where: { fipsCode: { in: [...new Set(states)] }, enabled: true },
    select: { fipsCode: true, config: true },
  });
  return new Map(
    plugins.flatMap((p) => (p.fipsCode ? [[p.fipsCode, p.config]] : [])),
  );
}

/** Each listed county's rule, by FIPS code; a county without one is absent. */
export async function countyRules(
  db: RegionPluginReader,
  countyFips: readonly string[],
): Promise<Map<string, CountyInitiativeRule>> {
  const configs = await stateConfigs(db, countyFips.map(stateOfCounty));
  const byState = new Map(
    [...configs].flatMap(([state, config]) => {
      const rule = countyRuleOf(config);
      return rule ? [[state, rule] as const] : [];
    }),
  );
  return new Map(
    countyFips.flatMap((fips) => {
      const rule = byState.get(stateOfCounty(fips));
      return rule ? [[fips, rule] as const] : [];
    }),
  );
}
