/**
 * Counting `date_parse` misses (#1647).
 *
 * A value date_parse can't read is kept as text, so it doesn't stop the
 * run — and it doesn't show up anywhere either. Extractors keep one tally
 * per run and turn it into `date_parse_miss` diagnostics, the same way
 * selector misses surface as `field_miss`.
 */

import type { SelectorFailure } from "@opuspopuli/common";

/** Per field: values date_parse was given, and how many it couldn't read. */
export type DateParseTally = Map<string, { attempts: number; misses: number }>;

/** A FieldTransformer.apply `onDateParse` callback that counts into `tally`. */
export function countDateParse(
  tally: DateParseTally,
  field: string,
): (parsed: boolean) => void {
  return (parsed) => {
    const counts = tally.get(field) ?? { attempts: 0, misses: 0 };
    counts.attempts++;
    if (!parsed) counts.misses++;
    tally.set(field, counts);
  };
}

/**
 * One `date_parse_miss` per field with any miss. Even one matters: the
 * unread text is stored where a date was expected. Each message is also
 * pushed onto `warnings`.
 */
export function dateParseFailures(
  tally: DateParseTally,
  warnings: string[],
): SelectorFailure[] {
  const failures: SelectorFailure[] = [];
  for (const [field, { attempts, misses }] of tally) {
    if (misses === 0) continue;
    const message = `Field "${field}" date_parse found no calendar date in ${misses}/${attempts} values; the text was kept as-is`;
    failures.push({
      kind: "date_parse_miss",
      field,
      missRatio: misses / attempts,
      message,
    });
    warnings.push(message);
  }
  return failures;
}
