import type { TFunction } from "i18next";
import type {
  InitiativeDenominator,
  InitiativeLaw,
  StatewideInitiative,
} from "@/lib/graphql/counties";

/**
 * A region's initiative rule, in the reader's words (#1559): the share as a
 * percentage in their locale, and what it is a share of. The citation is the
 * region's own and is shown as written.
 */

/** A share of the vote as the reader writes a percentage: "10%", "10 %". */
export function percent(share: number, language: string): string {
  return new Intl.NumberFormat(language, {
    style: "percent",
    maximumFractionDigits: 1,
  }).format(share);
}

/** What the share is of, in the reader's language. */
export function denominatorWords(
  t: TFunction,
  denominator: InitiativeDenominator,
): string {
  return t(`initiative.denominator.${denominator.toLowerCase()}`, {
    ns: "common",
  });
}

/** A county rule complete enough to state: a law, a share and its base. */
export type StatedLaw = InitiativeLaw & {
  share: number;
  denominator: InitiativeDenominator;
};

export function statedLaw(
  law: InitiativeLaw | null | undefined,
): StatedLaw | null {
  return law?.share && law.denominator && law.url.startsWith("https://")
    ? (law as StatedLaw)
    : null;
}

/** The region's rules as a page states them (lib/server/initiative). */
export interface InitiativeRules {
  /** The county rule, and the election year its figures describe. */
  readonly county: (StatedLaw & { year: number }) | null;
  readonly statewide: StatewideInitiative | null;
}

export const NO_RULES: InitiativeRules = { county: null, statewide: null };
