import { edgeQuery } from "./edge-read";
import {
  STATEWIDE_INITIATIVE_FIELDS,
  type InitiativeLaw,
  type StatewideInitiative,
} from "@/lib/graphql/counties";
import {
  NO_RULES,
  statedLaw,
  type InitiativeRules,
} from "@/lib/region/initiative";

/**
 * The region's initiative rules, read on the server for the landing page
 * (#1559): its copy states the law, the share and the figures, and it must
 * be in the server's HTML so the hero doesn't move when they arrive (#1111).
 * A failed read gives no rules, and the page says what it can without them.
 */

const RULES_TTL_SECONDS = 6 * 3_600;

const QUERY = `query InitiativeRules {
  statewideInitiative { ${STATEWIDE_INITIATIVE_FIELDS} }
  countyThresholds {
    gubernatorialYear
    legalBasis { citation url share specialElectionShare denominator }
  }
}`;

interface RulesData {
  statewideInitiative: StatewideInitiative | null;
  countyThresholds: {
    gubernatorialYear: number;
    legalBasis: InitiativeLaw | null;
  }[];
}

export async function fetchInitiativeRules(
  query: typeof edgeQuery = edgeQuery,
): Promise<InitiativeRules> {
  const data = await query<RulesData>(QUERY, undefined, {
    ttl: RULES_TTL_SECONDS,
  });
  if (!data) return NO_RULES;
  const row = data.countyThresholds.find((c) => statedLaw(c.legalBasis));
  const law = statedLaw(row?.legalBasis);
  return {
    county: row && law ? { ...law, year: row.gubernatorialYear } : null,
    statewide: data.statewideInitiative,
  };
}
