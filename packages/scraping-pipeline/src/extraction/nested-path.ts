/**
 * Dot-notation paths into a record (e.g. "contactInfo.website").
 *
 * Shared by the HTML extractor and the API handler so that a field named
 * `contactInfo.email` nests the same way whichever source type sets it
 * (#1605). Before, the API handler wrote the dotted name as one flat key,
 * which the domain schemas then stripped without a word.
 */

/**
 * Segments that would reach Object.prototype instead of the record. Paths
 * come from region config, not from scraped data, but a config typo should
 * not be able to pollute every object in the process.
 */
const UNSAFE_SEGMENTS = new Set(["__proto__", "prototype", "constructor"]);

function splitPath(path: string): string[] | undefined {
  const parts = path.split(".");
  if (parts.some((p) => p === "" || UNSAFE_SEGMENTS.has(p))) return undefined;
  return parts;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Set `value` at `path`, creating intermediate objects as needed. A path
 * without a dot is a plain key. An intermediate that is not a plain object
 * is replaced. An unsafe or empty segment leaves the record untouched.
 */
export function setNestedValue(
  data: Record<string, unknown>,
  path: string,
  value: unknown,
): void {
  const parts = splitPath(path);
  if (!parts) return;

  let current = data;
  for (const key of parts.slice(0, -1)) {
    if (!isPlainRecord(current[key])) {
      current[key] = {};
    }
    current = current[key] as Record<string, unknown>;
  }
  current[parts.at(-1)!] = value;
}

/** Read the value at `path`, or undefined when any segment is missing. */
export function getNestedValue(
  data: Record<string, unknown>,
  path: string,
): unknown {
  const parts = splitPath(path);
  if (!parts) return undefined;

  let current: unknown = data;
  for (const key of parts) {
    if (!isPlainRecord(current) || !Object.hasOwn(current, key)) {
      return undefined;
    }
    current = current[key];
  }
  return current;
}

/**
 * Remove the value at `path`. Parents are left in place, even when emptied:
 * deleting `contactInfo.website` must not take `contactInfo.email` with it.
 */
export function deleteNestedValue(
  data: Record<string, unknown>,
  path: string,
): void {
  const parts = splitPath(path);
  if (!parts) return;

  const parent =
    parts.length === 1
      ? data
      : getNestedValue(data, parts.slice(0, -1).join("."));
  if (isPlainRecord(parent)) {
    delete parent[parts.at(-1)!];
  }
}
