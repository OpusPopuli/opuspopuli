import { Injectable } from '@nestjs/common';
import { DbService } from '@opuspopuli/relationaldb-provider';
import type {
  CheapestNeighborModel,
  CountyThresholdModel,
  InitiativeDenominatorGQL,
  StatewideInitiativeModel,
} from './models/county-threshold.model';
import {
  countyRules,
  signaturesFor,
  statewideRuleOf,
  type StatewideInitiativeRule,
} from './initiative-rules';

/** A state's region plugin is the one whose FIPS code is two digits. */
const STATE_FIPS = /^\d{2}$/;

/** The county fields the read path needs, before derivation. */
interface ThresholdRow {
  fips: string;
  name: string;
  gubernatorialVotes: number;
  gubernatorialYear: number;
  registeredVoters: number | null;
  population: number | null;
  populationSource: string | null;
  populationAsOf: Date | null;
  sourceUrl: string;
  retrievedAt: Date;
}

/**
 * Read side for county thresholds.
 *
 * Every figure a consumer sees is derived here rather than stored, so a
 * rendered number cannot disagree with the vote total it claims to come from.
 * See #1106 for why `signatures_required` is deliberately absent from the
 * table.
 *
 * Public records only. This service must never join to user, signup or
 * activation data — epic #1105, criterion 9.
 */
@Injectable()
export class CountyThresholdQueryService {
  constructor(private readonly db: DbService) {}

  /**
   * All counties with thresholds, cheapest first.
   *
   * Ordered by the derived requirement rather than by name, because the
   * question the page answers is "where is this achievable" — and it makes
   * `rank` a position in the returned list rather than a second sort.
   */
  async findAll(): Promise<CountyThresholdModel[]> {
    const rows = await this.db.$queryRaw<ThresholdRow[]>`
      SELECT t.fips,
             j.name,
             t.gubernatorial_votes  AS "gubernatorialVotes",
             t.gubernatorial_year   AS "gubernatorialYear",
             t.registered_voters    AS "registeredVoters",
             t.population,
             t.population_source    AS "populationSource",
             t.population_as_of     AS "populationAsOf",
             t.source_url           AS "sourceUrl",
             t.retrieved_at         AS "retrievedAt"
      FROM county_thresholds t
      JOIN jurisdictions j ON j.fips_code = t.fips AND j.type = 'COUNTY'
      ORDER BY t.gubernatorial_votes ASC, j.name ASC
    `;

    // The rule is the region's (#1559): its share, rounding and law, from
    // the state's config. A county whose state declares none shows no
    // requirement rather than one computed under another state's law.
    const rules = await countyRules(
      this.db,
      rows.map((r) => r.fips),
    );
    const ruled = rows.flatMap((row) => {
      const rule = rules.get(row.fips);
      if (!rule) return [];
      const signaturesRequired = signaturesFor(
        row.gubernatorialVotes,
        rule.share,
        rule.rounding,
      );
      return [{ row, rule, signaturesRequired }];
    });
    // Fewest first, as the page asks "where is this achievable"; rank is the
    // position in this order.
    ruled.sort(
      (a, b) =>
        a.signaturesRequired - b.signaturesRequired ||
        a.row.gubernatorialVotes - b.row.gubernatorialVotes ||
        a.row.name.localeCompare(b.row.name),
    );

    const signaturesByFips = new Map(
      ruled.map((r) => [r.row.fips, r.signaturesRequired]),
    );
    const nameByFips = new Map(ruled.map((r) => [r.row.fips, r.row.name]));
    const cheapest = await this.cheapestNeighbors(signaturesByFips, nameByFips);

    return ruled.map(({ row, rule, signaturesRequired }, index) => ({
      ...row,
      legalBasis: {
        citation: rule.citation,
        url: rule.url,
        share: rule.share,
        specialElectionShare: rule.specialElectionShare,
        denominator: rule.denominator as InitiativeDenominatorGQL,
      },
      signaturesRequired,
      shareOfRegistered: row.registeredVoters
        ? signaturesRequired / row.registeredVoters
        : null,
      // 1-based because "rank 0" reads as an error, not a winner.
      rank: index + 1,
      cheapestNeighbor: cheapest.get(row.fips) ?? null,
    }));
  }

  /**
   * The state's own initiative requirements (#1559), under the rule the
   * enabled state region declares, from its counties' vote totals summed.
   *
   * Null without a rule, without every county's total from one record and
   * one election, or with no counties at all: a sum across two records or
   * two cycles is no figure anyone published.
   */
  async statewide(): Promise<StatewideInitiativeModel | null> {
    const plugins = await this.db.regionPlugin.findMany({
      where: { enabled: true, fipsCode: { not: null } },
      select: { fipsCode: true, config: true },
      orderBy: { fipsCode: 'asc' },
    });
    for (const plugin of plugins) {
      const state = plugin.fipsCode ?? '';
      const rule = STATE_FIPS.test(state)
        ? statewideRuleOf(plugin.config)
        : null;
      if (rule) return this.statewideFor(state, rule);
    }
    return null;
  }

  private async statewideFor(
    state: string,
    rule: StatewideInitiativeRule,
  ): Promise<StatewideInitiativeModel | null> {
    const rows = await this.db.countyThreshold.findMany({
      where: { fips: { startsWith: state } },
      select: {
        gubernatorialVotes: true,
        gubernatorialYear: true,
        sourceUrl: true,
        retrievedAt: true,
      },
    });
    const years = new Set(rows.map((r) => r.gubernatorialYear));
    const sources = new Set(rows.map((r) => r.sourceUrl));
    if (rows.length === 0 || years.size !== 1 || sources.size !== 1) {
      return null;
    }
    const votes = rows.reduce((sum, r) => sum + r.gubernatorialVotes, 0);
    return {
      statuteSignatures: signaturesFor(votes, rule.statuteShare, rule.rounding),
      amendmentSignatures: signaturesFor(
        votes,
        rule.amendmentShare,
        rule.rounding,
      ),
      statuteShare: rule.statuteShare,
      amendmentShare: rule.amendmentShare,
      denominator: rule.denominator as InitiativeDenominatorGQL,
      votes,
      year: rows[0].gubernatorialYear,
      citation: rule.citation,
      url: rule.url,
      sourceUrl: rows[0].sourceUrl,
      retrievedAt: new Date(
        Math.max(...rows.map((r) => r.retrievedAt.getTime())),
      ),
    };
  }

  /**
   * For each county, the adjacent county needing the fewest signatures.
   *
   * One query for every edge, resolved in memory against figures already
   * derived above — 58 counties and 288 edges, so a per-county query would be
   * 58 round trips to answer a question one round trip already contains.
   */
  private async cheapestNeighbors(
    signaturesByFips: Map<string, number>,
    nameByFips: Map<string, string>,
  ): Promise<Map<string, CheapestNeighborModel>> {
    const edges = await this.db.countyAdjacency.findMany({
      select: { fips: true, neighbor: true },
    });

    const best = new Map<string, CheapestNeighborModel>();
    for (const edge of edges) {
      const signaturesRequired = signaturesByFips.get(edge.neighbor);
      const name = nameByFips.get(edge.neighbor);
      // An edge can point at a county with no threshold row yet; skip rather
      // than reporting a neighbour whose figure we cannot state.
      if (signaturesRequired === undefined || name === undefined) continue;

      const current = best.get(edge.fips);
      if (!current || signaturesRequired < current.signaturesRequired) {
        best.set(edge.fips, {
          fips: edge.neighbor,
          name,
          signaturesRequired,
        });
      }
    }
    return best;
  }
}
