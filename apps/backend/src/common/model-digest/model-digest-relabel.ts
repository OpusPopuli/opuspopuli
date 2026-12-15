import { Prisma } from '@opuspopuli/relationaldb-provider';

/**
 * One-time relabel of model digests recorded before #1591.
 *
 * Until #1591 the Ollama providers recorded the `/api/tags` digest — the
 * sha256 of Ollama's MANIFEST — as the model digest. They now record the
 * sha256 of the weights blob. The digest is also the model axis of output
 * currency (`outputCurrency`, `buildSkipKey`), so changing its meaning would
 * mark every stored AI output stale and regenerate it (~1,030 outputs and 72
 * embeddings on UAT), rewriting published text at temperature 1.
 *
 * Instead, a row whose digest equals the LIVE manifest digest of a tag is
 * given that tag's weights digest. That is provably the same build: the
 * installed manifest's model layer IS those weights. A row recorded under any
 * other manifest is left exactly as recorded — we cannot say which weights it
 * named, and a real weights change must still read as stale.
 *
 * Idempotent and race-safe: each statement is `UPDATE … SET col = <weights>
 * WHERE col = <manifest>`, so a second run (or a second process running it
 * at the same moment) matches nothing.
 */

/** A digest column a bounded context owns: `table.column`, snake_case. */
export interface DigestColumn {
  table: string;
  column: string;
}

/** What the relabel needs from an LLM or embeddings provider. */
export interface DigestSource {
  getModelDigest?(): Promise<string | undefined>;
  getManifestDigest?(): Promise<string | undefined>;
}

/** Rows at `manifest` become `weights`. */
export interface RelabelPair {
  manifest: string;
  weights: string;
}

/** A pair to apply, or why there is none. */
export type PairResolution =
  | { kind: 'pair'; pair: RelabelPair }
  | { kind: 'skip'; reason: string };

/** One group: the providers whose digests a set of columns recorded. */
export interface RelabelGroup {
  /** For the log line, e.g. `llm` or `embeddings`. */
  name: string;
  sources: readonly DigestSource[];
  columns: readonly DigestColumn[];
}

/** Minimal logger — the structured Nest logger satisfies it. */
export interface RelabelLogger {
  log(message: string): void;
  warn(message: string): void;
}

/** What `$executeRaw` needs; `DbService` satisfies it. */
export interface RawExecutor {
  $executeRaw(query: Prisma.Sql): Promise<number>;
}

/**
 * Identifiers cannot be bound parameters, so they are interpolated — and
 * therefore only ever come from the constant column lists in this repo.
 * This check makes that a guarantee rather than a convention.
 */
const IDENTIFIER = /^[a-z][a-z0-9_]*$/;

/** The one skip that is not a problem: nothing to relabel. */
const AGREE = 'digests already agree';

/**
 * Whether two resolved digests support a relabel. Either unresolved means
 * skip: the relabel never writes an unknown, and never guesses.
 */
export function relabelPair(
  weights: string | undefined,
  manifest: string | undefined,
): PairResolution {
  if (!weights) return { kind: 'skip', reason: 'weights digest unresolved' };
  if (!manifest) return { kind: 'skip', reason: 'manifest digest unresolved' };
  if (weights === manifest) {
    return { kind: 'skip', reason: AGREE };
  }
  return { kind: 'pair', pair: { manifest, weights } };
}

/** Ask a provider for both digests. Never throws: a failure is unresolved. */
export async function resolvePair(
  source: DigestSource,
): Promise<PairResolution> {
  const [weights, manifest] = await Promise.all([
    safely(source.getModelDigest?.bind(source)),
    safely(source.getManifestDigest?.bind(source)),
  ]);
  return relabelPair(weights, manifest);
}

/**
 * One pair per manifest. Two lanes on the same model resolve the same pair
 * twice; a manifest that resolved to two DIFFERENT weights digests (it cannot,
 * unless something is badly wrong) is dropped rather than applied either way.
 */
export function mergePairs(pairs: readonly RelabelPair[]): {
  pairs: RelabelPair[];
  conflicts: string[];
} {
  const byManifest = new Map<string, string | null>();
  for (const { manifest, weights } of pairs) {
    const seen = byManifest.get(manifest);
    if (seen === undefined) byManifest.set(manifest, weights);
    else if (seen !== weights) byManifest.set(manifest, null);
  }
  const merged: RelabelPair[] = [];
  const conflicts: string[] = [];
  for (const [manifest, weights] of byManifest) {
    if (weights === null) conflicts.push(manifest);
    else merged.push({ manifest, weights });
  }
  return { pairs: merged, conflicts };
}

/**
 * Apply every pair to every column. Returns rows changed per `table.column`.
 * Values are bound parameters; identifiers are checked against
 * {@link IDENTIFIER}. No timestamps move — only the digest is corrected.
 */
export async function relabelColumns(
  db: RawExecutor,
  columns: readonly DigestColumn[],
  pairs: readonly RelabelPair[],
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (const { table, column } of columns) {
    assertIdentifier(table);
    assertIdentifier(column);
    const t = Prisma.raw(`"${table}"`);
    const c = Prisma.raw(`"${column}"`);
    let changed = 0;
    for (const { manifest, weights } of pairs) {
      changed += await db.$executeRaw(
        Prisma.sql`UPDATE ${t} SET ${c} = ${weights} WHERE ${c} = ${manifest}`,
      );
    }
    counts.set(`${table}.${column}`, changed);
  }
  return counts;
}

/**
 * Run the relabel for one bounded context. Logs counts and digest prefixes
 * only — never row content. Never throws: a failure costs, at worst, one
 * regeneration of the affected outputs, which is not worth refusing to boot.
 *
 * @returns rows changed in total
 */
export async function relabelModelDigests(
  db: RawExecutor,
  logger: RelabelLogger,
  groups: readonly RelabelGroup[],
): Promise<number> {
  let total = 0;
  for (const group of groups) {
    try {
      total += await relabelGroup(db, logger, group);
    } catch (error) {
      logger.warn(
        `Model digest relabel (${group.name}) failed; rows recorded under the ` +
          `manifest digest will read as stale: ${(error as Error).message}`,
      );
    }
  }
  return total;
}

async function relabelGroup(
  db: RawExecutor,
  logger: RelabelLogger,
  group: RelabelGroup,
): Promise<number> {
  const resolved = await Promise.all(group.sources.map(resolvePair));
  const found: RelabelPair[] = [];
  for (const r of resolved) {
    if (r.kind === 'pair') found.push(r.pair);
    else logSkip(logger, group.name, r.reason);
  }
  const { pairs, conflicts } = mergePairs(found);
  for (const manifest of conflicts) {
    logger.warn(
      `Model digest relabel (${group.name}): manifest ${short(manifest)} ` +
        `resolved to two different weights digests; left as recorded`,
    );
  }
  if (pairs.length === 0) return 0;

  const counts = await relabelColumns(db, group.columns, pairs);
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  const touched = [...counts]
    .filter(([, n]) => n > 0)
    .map(([col, n]) => `${col}=${n}`)
    .join(', ');
  const moved = pairs
    .map((p) => `${short(p.manifest)}→${short(p.weights)}`)
    .join(', ');
  const where = touched ? ': ' + touched : '';
  logger.log(
    `Model digest relabel (${group.name}): ${total} row(s) moved from the ` +
      `manifest to the weights digest (${moved})${where}`,
  );
  return total;
}

/**
 * An unresolved digest is a warning: if the provider is Ollama and was merely
 * unreachable, rows still carrying its manifest digest will read as stale and
 * regenerate once on the next sync. Restarting once Ollama is up avoids it.
 * (An in-process embedder has no digest at all and lands here too.)
 */
function logSkip(logger: RelabelLogger, group: string, reason: string): void {
  if (reason === AGREE) {
    logger.log(`Model digest relabel (${group}): ${reason}`);
    return;
  }
  logger.warn(
    `Model digest relabel (${group}): ${reason}; nothing relabelled. If this ` +
      `provider is Ollama and was unreachable, restart this process once it ` +
      `is up, before the next sync, or outputs under its manifest digest ` +
      `regenerate once.`,
  );
}

function assertIdentifier(name: string): void {
  if (!IDENTIFIER.test(name)) {
    throw new Error(`Not a safe SQL identifier: ${JSON.stringify(name)}`);
  }
}

async function safely(
  fn: (() => Promise<string | undefined>) | undefined,
): Promise<string | undefined> {
  if (!fn) return undefined;
  try {
    return await fn();
  } catch {
    return undefined;
  }
}

function short(digest: string): string {
  return digest.slice(0, 12);
}
