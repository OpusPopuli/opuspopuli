/**
 * Data sources that could not be read, collected per sync (#1595).
 *
 * A declarative plugin isolates each source (#801): one source failing must
 * not discard what the others fetched, so the plugin carries on and returns
 * the rest. That kept partial progress but lost the failure — a sync whose
 * every source answered 403 finished as "succeeded, 0 items", which reads
 * exactly like a county with nothing to report. Sonoma's meetings went three
 * months stale that way.
 *
 * The fetch methods return plain arrays, and the sync reaches them through
 * the region service as well as directly, so the failures travel beside the
 * call instead of through it: the sync opens a collection around one data
 * type, and the plugin reports into whichever collection it is running in.
 * Outside a collection a report goes nowhere, and the plugin's WARN remains.
 */

import { AsyncLocalStorage } from "node:async_hooks";

/** One source that produced nothing because it could not be read. */
export interface SourceFailure {
  dataType: string;
  url: string;
  message: string;
}

const collector = new AsyncLocalStorage<SourceFailure[]>();

/** Run `work`, returning its value and every source failure reported inside it. */
export async function collectSourceFailures<T>(
  work: () => Promise<T>,
): Promise<{ value: T; failures: SourceFailure[] }> {
  const failures: SourceFailure[] = [];
  const value = await collector.run(failures, work);
  return { value, failures };
}

/** Record a failed source in the collection this call is running in, if any. */
export function reportSourceFailure(failure: SourceFailure): void {
  collector.getStore()?.push(failure);
}

/**
 * One line for the job's error list. Query strings go, in the URL and in the
 * message alike: an API source may carry its key there, and an upstream error
 * can quote the URL it requested.
 */
export function describeSourceFailure(failure: SourceFailure): string {
  return `${failure.dataType} source ${withoutQueryStrings(failure.url)} failed: ${withoutQueryStrings(failure.message)}`;
}

/** Every URL in `text`, cut at its query string. */
export function withoutQueryStrings(text: string): string {
  return text.replace(/(https?:\/\/[^\s?#]+)[?#]\S*/g, "$1");
}
