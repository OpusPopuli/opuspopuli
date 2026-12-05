import type { DbService } from '@opuspopuli/relationaldb-provider';

/**
 * Reading a state's official county files (#1107, #1485): the fetch, the
 * delimited parser and the county-name matching that county thresholds and
 * county statistics share.
 */

/**
 * Fetch a source file, failing on any status but success. A keyed request
 * passes the URL errors should name instead (never the one with the key),
 * and refuses redirects: the Census answers a bad key with a 302 to an HTML
 * page, which followed would read as a 200.
 */
export async function fetchOk(
  url: string,
  keyed?: { shownAs: string },
): Promise<Response> {
  const shownAs = keyed?.shownAs ?? url;
  const response = await fetch(url, keyed ? { redirect: 'manual' } : undefined);
  if (!response.ok) {
    throw new Error(
      `Fetching ${shownAs} failed: HTTP ${response.status} ${response.statusText}`,
    );
  }
  return response;
}

/**
 * Consume one quoted field, starting just after its opening quote.
 *
 * Split out so `parseDelimited` stays a flat scan: the doubled-quote escape is
 * the only genuinely fiddly part of CSV, and it reads better alone.
 */
function readQuotedField(
  text: string,
  start: number,
): { value: string; next: number } {
  let value = '';
  let i = start;

  while (i < text.length) {
    const ch = text[i];
    if (ch !== '"') {
      value += ch;
      i++;
      continue;
    }
    // A doubled quote inside a quoted field is a literal quote.
    if (text[i + 1] === '"') {
      value += '"';
      i += 2;
      continue;
    }
    return { value, next: i + 1 };
  }
  return { value, next: i };
}

/**
 * Split delimited text into rows of fields, honouring quoted values.
 *
 * A bare `split(",")` corrupts any row with a quoted comma — and a population
 * figure attached to the wrong county is exactly the kind of error that looks
 * entirely plausible on a page.
 */
export function parseDelimited(text: string, delimiter = ','): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';

  const endField = (): void => {
    row.push(field);
    field = '';
  };
  const endRow = (): void => {
    endField();
    rows.push(row);
    row = [];
  };

  let i = 0;
  while (i < text.length) {
    const ch = text[i];

    if (ch === '"') {
      const quoted = readQuotedField(text, i + 1);
      field += quoted.value;
      i = quoted.next;
      continue;
    }

    if (ch === delimiter) endField();
    else if (ch === '\n') endRow();
    else if (ch !== '\r') field += ch;
    i++;
  }

  if (field !== '' || row.length > 0) endRow();
  return rows;
}

/**
 * "Nevada County" and "Nevada" are the same place.
 *
 * The jurisdictions table carries the full display name; the state's
 * spreadsheets carry the bare one. Normalizing both sides means a future
 * "City and County of San Francisco" mismatch surfaces as a named error from
 * persist() rather than a county silently missing from the map.
 */
export function normalizeCountyName(name: string): string {
  return name
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\s+County$/i, '')
    .toLowerCase();
}

/** County display name → FIPS, for the counties loaded as jurisdictions. */
export async function countyFipsByName(
  db: DbService,
  stateCode: string,
): Promise<Map<string, string>> {
  const counties = await db.jurisdiction.findMany({
    where: { type: 'COUNTY', stateCode },
    select: { name: true, fipsCode: true },
  });
  const byName = new Map<string, string>();
  for (const c of counties) {
    if (!c.fipsCode) continue;
    // Jurisdictions are named "Nevada County"; the spreadsheets say "Nevada".
    const name = normalizeCountyName(c.name);
    const other = byName.get(name);
    if (other && other !== c.fipsCode) {
      // Two counties one name apart would send a row to whichever loaded
      // last: refuse to match by name rather than guess.
      throw new Error(
        `Counties ${other} and ${c.fipsCode} in ${stateCode} share the name "${name}", so a file naming them can't be read`,
      );
    }
    byName.set(name, c.fipsCode);
  }
  return byName;
}
