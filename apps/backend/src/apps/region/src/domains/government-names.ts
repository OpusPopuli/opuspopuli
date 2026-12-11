import { JurisdictionTypeGQL } from './models/jurisdiction.model';
import type {
  ChamberNamesModel,
  CountyBoardNamesModel,
  GovernmentNamesModel,
  LocalizedTextModel,
} from './models/government-names.model';

/**
 * A region's names for its government, from its config (#1557). Anything
 * missing or malformed reads as not named, so the copy falls back to its
 * generic wording rather than show a blank.
 */

const CHAMBER_TYPES = new Set<string>([
  JurisdictionTypeGQL.STATE_ASSEMBLY_DISTRICT,
  JurisdictionTypeGQL.STATE_SENATE_DISTRICT,
]);

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

/** A name in English and, where given, Spanish; null without English. */
function localizedOf(value: unknown): LocalizedTextModel | null {
  const words = value as { en?: unknown; es?: unknown } | null;
  const en = text(words?.en);
  return en ? { en, es: text(words?.es) } : null;
}

function chamberOf(value: unknown): ChamberNamesModel | null {
  const c = value as {
    districtType?: unknown;
    chamber?: unknown;
    member?: unknown;
  } | null;
  const type = typeof c?.districtType === 'string' ? c.districtType : '';
  const chamber = localizedOf(c?.chamber);
  const member = localizedOf(c?.member);
  if (!CHAMBER_TYPES.has(type) || !chamber || !member) return null;
  return {
    districtType: type as JurisdictionTypeGQL,
    chamber,
    member,
  };
}

function boardOf(value: unknown): CountyBoardNamesModel | null {
  const b = value as { name?: unknown; member?: unknown } | null;
  const name = localizedOf(b?.name);
  const member = localizedOf(b?.member);
  return name && member ? { name, member } : null;
}

export function governmentNamesOf(config: unknown): GovernmentNamesModel {
  const c = config as {
    legislature?: { chambers?: unknown };
    countyBoard?: unknown;
  } | null;
  const declared = c?.legislature?.chambers;
  const chambers = (Array.isArray(declared) ? declared : [])
    .map(chamberOf)
    .filter((x): x is ChamberNamesModel => x !== null)
    // One name per chamber: the first a config gives.
    .filter(
      (x, i, all) =>
        all.findIndex((y) => y.districtType === x.districtType) === i,
    );
  return { chambers, countyBoard: boardOf(c?.countyBoard) };
}
