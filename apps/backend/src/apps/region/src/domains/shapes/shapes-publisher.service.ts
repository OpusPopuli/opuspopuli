import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { IStorageProvider } from '@opuspopuli/common';
import { DbService, Prisma } from '@opuspopuli/relationaldb-provider';
import { countyRules, signaturesFor } from '../initiative-rules';
import {
  type CountyCardInput,
  findFontDir,
  renderCountyCard,
} from './county-card';
import { REGION_FRAME } from './shapes-builder.service';
import {
  FRAME_INCLUDE,
  type FrameWithShapes,
  countyShapesOf,
  regionShapesOf,
} from './shapes-query.service';

/**
 * The public bucket the shapes are published to. Fixed, not configured: the
 * node's tunnel exposes exactly `/storage/v1/object/public/shapes/` and
 * nothing else (opuspopuli-node infra/cloudflare/assets.tf).
 */
export const SHAPES_BUCKET = 'shapes';
export const MANIFEST_KEY = 'manifest.json';

/** A versioned file never changes: its name is a hash of the bytes. */
const VERSION_MAX_AGE_SECONDS = 365 * 24 * 3_600;
/** The manifest is the only thing that moves; the edge rechecks it often. */
const MANIFEST_MAX_AGE_SECONDS = 60;
/** Current and previous, so a reader mid-swap still finds the files it was sent to. */
const KEEP_VERSIONS = 2;
/** 64 bits of SHA-256: a name, not a signature. */
const VERSION_HEX_LENGTH = 16;

/**
 * Long enough for a region's files, a few MB with the share cards, to render
 * and upload under the lock.
 */
const PUBLISH_TIMEOUT_MS = 5 * 60_000;
const MANIFEST_READ_TIMEOUT_MS = 5_000;

const NONE = { files: 0, bytes: 0, pruned: 0 } as const;

/** A FIPS becomes part of a storage key: plain codes only. */
const SAFE_FIPS = /^[A-Za-z0-9-]{1,20}$/;

/**
 * What the frontend reads first. Paths are relative to the bucket's public
 * URL, so the same manifest works behind any host.
 */
export interface ShapesManifest {
  schema: 1;
  version: string;
  publishedAt: string;
  /** Jurisdiction type → its region-frame file. */
  region: Record<string, string>;
  /** County FIPS → its county-frame file. */
  counties: Record<string, string>;
  /**
   * County FIPS → its share card, a 1200×630 PNG (#1113). Only counties with
   * a threshold; absent when the cards couldn't be drawn.
   */
  cards?: Record<string, string>;
}

export interface ShapesPublishResult {
  skipped?: /** No storage provider, or one that can't take server uploads. */
    | 'no-storage'
    /** Nothing built yet. */
    | 'no-shapes'
    /** The live manifest already names this exact version. */
    | 'up-to-date'
    /** Another service is publishing right now. */
    | 'busy';
  version?: string;
  files: number;
  bytes: number;
  /** Old versions removed from storage this run. */
  pruned: number;
  /** Set by the caller when publishing threw. */
  error?: string;
}

/** One published file: its bytes and how to serve them. */
interface RenderedFile {
  body: Buffer;
  contentType: string;
}

/** File name → file, in a stable order. */
type RenderedFiles = Map<string, RenderedFile>;

const JSON_TYPE = 'application/json';
const PNG_TYPE = 'image/png';

/**
 * Publishes the built map shapes as static files (#1498), so the map reads
 * them from the edge instead of through the gateway:
 *
 *   shapes/<version>/region-<TYPE>.json   one per type in the region frame
 *   shapes/<version>/county-<fips>.json   one per county frame
 *   shapes/<version>/card-<fips>.png      one share card per county (#1113)
 *   shapes/manifest.json                  names the current version
 *
 * `<version>` hashes the files' bytes, so a URL's content never changes and
 * the edge may keep it for a year. Files go up first and the manifest last,
 * so a reader never follows a manifest to a version still being written.
 *
 * The JSON bodies are exactly what the region service's shape queries
 * return, so the frontend's types describe both. The cards draw each
 * county's threshold beside its outline, from the same snapshot, so a
 * changed figure is a new version and every link preview moves with it.
 * Public geography and public records only.
 */
@Injectable()
export class ShapesPublisherService {
  private readonly logger = new Logger(ShapesPublisherService.name);
  /**
   * Overridden only by the integration test, which must not write into the
   * dev stack's real bucket: unlike Postgres, storage has no `_test` twin.
   */
  protected readonly bucket: string = SHAPES_BUCKET;
  /** Where the card fonts are; null skips the cards. Overridden in tests. */
  protected readonly fontDir: string | null = findFontDir();

  constructor(
    private readonly db: DbService,
    @Optional()
    @Inject('STORAGE_PROVIDER')
    private readonly storage: IStorageProvider | null,
  ) {}

  async publish(): Promise<ShapesPublishResult> {
    const storage = this.storage;
    if (!storage?.putStream) return { ...NONE, skipped: 'no-storage' };
    return this.db.$transaction(
      (tx) => this.publishLocked(tx, storage as UploadingStorage),
      // Repeatable read: every file comes from one snapshot, so a rebuild
      // committing mid-render can't produce a version mixing old and new.
      // The builder replaces all frames in one transaction, so a snapshot
      // sees one build or the other.
      {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        timeout: PUBLISH_TIMEOUT_MS,
      },
    );
  }

  /**
   * One publisher at a time, across the region service and the workers: a
   * second that rendered older shapes and wrote its manifest last would
   * point readers back at them. The lock is the transaction's first
   * statement, so its snapshot is taken after any earlier publisher
   * committed — the last to publish always has the newest shapes.
   */
  private async publishLocked(
    tx: Prisma.TransactionClient,
    storage: UploadingStorage,
  ): Promise<ShapesPublishResult> {
    const [{ locked }] = await tx.$queryRaw<{ locked: boolean }[]>`
      SELECT pg_try_advisory_xact_lock(hashtext('opuspopuli:shapes-publish')) AS locked
    `;
    if (!locked) return { ...NONE, skipped: 'busy' };

    const frames = await tx.shapeFrame.findMany({ include: FRAME_INCLUDE });
    const files = render(frames);
    if (!files) return { ...NONE, skipped: 'no-shapes' };
    await this.addCards(tx, frames, files);
    const version = versionOf(files);
    const bytes = byteSizeOf(files);

    // What readers are actually sent, not what the database remembers: a
    // bucket emptied or recreated behind the database republishes here.
    if ((await this.liveVersion(storage)) === version) {
      await record(
        this.db,
        { version, fileCount: files.size, byteSize: bytes },
        false,
      );
      return { ...NONE, skipped: 'up-to-date', version };
    }

    await this.upload(storage, version, files);
    await record(
      this.db,
      { version, fileCount: files.size, byteSize: bytes },
      true,
    );
    const pruned = await this.prune(storage);
    this.logger.log(
      `ShapesPublisher: published ${version} (${files.size} files, ${bytes} bytes); pruned ${pruned}.`,
    );
    return { version, files: files.size, bytes, pruned };
  }

  /**
   * One share card per county with a threshold, from the same snapshot as
   * the shapes. Without the fonts the shapes still publish, and the log says
   * why the cards didn't: a missing card must never hold up the map.
   */
  private async addCards(
    tx: Prisma.TransactionClient,
    frames: FrameWithShapes[],
    files: RenderedFiles,
  ): Promise<void> {
    if (!this.fontDir) {
      this.logger.error(
        'ShapesPublisher: card fonts not found (apps/backend/assets/fonts); publishing without share cards.',
      );
      return;
    }
    const thresholds = await tx.countyThreshold.findMany({
      include: { jurisdiction: { select: { name: true } } },
      orderBy: { fips: 'asc' },
    });
    const outlines = new Map(frames.flatMap(outlineEntry));
    // All or none, and never at the map's expense: a render that throws (the
    // native binding missing from an image, a path resvg refuses) publishes
    // the shapes without cards, rather than fail the whole publication.
    // The region's rule, as the read path applies it (#1559): a county whose
    // region declares none gets no card rather than another region's figure.
    const rules = await countyRules(
      tx,
      thresholds.map((t) => t.fips),
    );
    const cards: RenderedFiles = new Map();
    try {
      for (const row of thresholds) {
        const rule = rules.get(row.fips);
        if (!SAFE_FIPS.test(row.fips) || !rule) continue;
        const card = await renderCountyCard(
          {
            name: row.jurisdiction.name,
            signaturesRequired: signaturesFor(
              row.gubernatorialVotes,
              rule.share,
              rule.rounding,
            ),
            electionYear: row.gubernatorialYear,
            sourceUrl: row.sourceUrl,
            legalBasis: { citation: rule.citation },
            outline: outlines.get(row.fips) ?? null,
          },
          this.fontDir,
        );
        cards.set(`card-${row.fips}.png`, {
          body: card,
          contentType: PNG_TYPE,
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `ShapesPublisher: share cards not drawn (${message}); publishing without them.`,
      );
      return;
    }
    for (const [name, card] of cards) files.set(name, card);
    sortInPlace(files);
  }

  /** The version the live manifest names, or null when it can't be read. */
  private async liveVersion(storage: UploadingStorage): Promise<string | null> {
    try {
      const url = await storage.getSignedUrl(this.bucket, MANIFEST_KEY, false, {
        expiresIn: 60,
      });
      const response = await fetch(url, {
        signal: AbortSignal.timeout(MANIFEST_READ_TIMEOUT_MS),
      });
      if (!response.ok) return null;
      const manifest = (await response.json()) as Partial<ShapesManifest>;
      return typeof manifest.version === 'string' ? manifest.version : null;
    } catch {
      // Missing, unreachable or unreadable: publish, which rewrites it.
      return null;
    }
  }

  /** The version's files, then the manifest that points at them. */
  private async upload(
    storage: UploadingStorage,
    version: string,
    files: RenderedFiles,
  ): Promise<void> {
    // A bucket that isn't public would publish files nobody can read; fail
    // loudly rather than record a version as published.
    const ready = (await storage.ensureBucket?.(this.bucket, false)) ?? true;
    if (!ready) throw new Error(`storage bucket ${this.bucket} unavailable`);

    // A failure partway leaves this version's files with no row; the next
    // run either completes the same version (same names) or, if the shapes
    // moved on, leaves them behind — a few hundred KB, never served.
    for (const [name, file] of files) {
      await this.put(
        storage,
        `${version}/${name}`,
        file,
        VERSION_MAX_AGE_SECONDS,
      );
    }
    await this.put(
      storage,
      MANIFEST_KEY,
      jsonFile(JSON.stringify(manifestFor(version, files))),
      MANIFEST_MAX_AGE_SECONDS,
    );
  }

  private async put(
    storage: UploadingStorage,
    key: string,
    file: RenderedFile,
    maxAge: number,
  ): Promise<void> {
    await storage.putStream(
      this.bucket,
      key,
      () => Readable.from([file.body]),
      {
        contentLength: file.body.byteLength,
        contentType: file.contentType,
        cacheMaxAgeSeconds: maxAge,
      },
    );
  }

  /**
   * Remove every version but the newest {@link KEEP_VERSIONS}. A version
   * whose files won't delete keeps its row, so the next run tries again.
   */
  private async prune(storage: UploadingStorage): Promise<number> {
    const stale = await this.db.shapePublication.findMany({
      orderBy: { publishedAt: 'desc' },
      skip: KEEP_VERSIONS,
      select: { version: true },
    });
    let pruned = 0;
    for (const { version } of stale) {
      if (await this.removeVersion(storage, version)) pruned += 1;
    }
    return pruned;
  }

  private async removeVersion(
    storage: UploadingStorage,
    version: string,
  ): Promise<boolean> {
    // Only storage failures are caught; a database error propagates.
    try {
      const { files } = await storage.listFiles(this.bucket, version);
      for (const file of files) {
        await storage.deleteFile(this.bucket, file.key);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `ShapesPublisher: could not prune ${version} (${message}); will retry.`,
      );
      return false;
    }
    await this.db.shapePublication.delete({ where: { version } });
    return true;
  }
}

/** A storage provider known to take server uploads. */
type UploadingStorage = IStorageProvider &
  Required<Pick<IStorageProvider, 'putStream'>>;

/**
 * Every file of the current build, from one snapshot of the frames, or null
 * before the first build. One file per type in the region frame, one per
 * county frame.
 */
function render(frames: FrameWithShapes[]): RenderedFiles | null {
  const region = frames.find((f) => f.frameKey === REGION_FRAME);
  if (!region) return null;

  const files: RenderedFiles = new Map();
  const types = [...new Set(region.shapes.map((s) => s.jurisdiction.type))];
  for (const type of types) {
    files.set(
      `region-${type}.json`,
      jsonFile(JSON.stringify(regionShapesOf(region, [type]))),
    );
  }
  for (const frame of frames) {
    const fips = frame.jurisdiction?.fipsCode;
    if (!fips || !SAFE_FIPS.test(fips)) continue;
    const shapes = countyShapesOf(frame, fips);
    if (shapes)
      files.set(`county-${fips}.json`, jsonFile(JSON.stringify(shapes)));
  }
  return files.size ? sortInPlace(files) : null;
}

/** A county frame's outline, keyed by its FIPS, for its card; none for the region frame. */
function outlineEntry(
  frame: FrameWithShapes,
): [string, NonNullable<CountyCardInput['outline']>][] {
  const fips = frame.jurisdiction?.fipsCode;
  if (!fips) return [];
  const shapes = countyShapesOf(frame, fips);
  if (!shapes) return [];
  return [[fips, { viewBox: shapes.viewBox, path: shapes.outline.path }]];
}

function jsonFile(body: string): RenderedFile {
  return { body: Buffer.from(body, 'utf8'), contentType: JSON_TYPE };
}

/** Name order, which the version hash depends on. */
function sortInPlace(files: RenderedFiles): RenderedFiles {
  const sorted = [...files].sort(byName);
  files.clear();
  for (const [name, file] of sorted) files.set(name, file);
  return files;
}

/**
 * Recorded after the manifest, so a failed upload is retried next run. Also
 * run when the live manifest already names the version but the row is gone
 * (the corpus transfer empties this table), so pruning keeps its history.
 *
 * Through the ordinary connection, not the snapshot transaction, though
 * still under its lock. The snapshot begins as the lock statement does, so a
 * publisher that committed in that instant wrote a row the snapshot can't
 * see; at read committed this sees it and updates it. And a failed statement
 * here can't abort the transaction holding the lock. Pruning reads and
 * deletes the same way, for the same reasons.
 *
 * `uploaded` stamps the time: pruning orders by it, so a version published
 * again (shapes that changed and changed back) must count as the newest, or
 * it could be pruned while it is the one readers were just sent.
 */
async function record(
  db: DbService,
  row: { version: string; fileCount: number; byteSize: number },
  uploaded: boolean,
): Promise<void> {
  try {
    await db.shapePublication.upsert({
      where: { version: row.version },
      create: row,
      update: uploaded ? { publishedAt: new Date() } : {},
    });
  } catch (err) {
    // Prisma's upsert reads, then writes: a row inserted between the two by
    // another writer is the same row, already recorded.
    if (isConcurrentWrite(err)) return;
    throw err;
  }
}

/** A unique violation (P2002) or a serialization failure (P2034 / 40001). */
function isConcurrentWrite(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError &&
    (err.code === 'P2002' || err.code === 'P2034')
  );
}

function byName([a]: [string, unknown], [b]: [string, unknown]): number {
  return a < b ? -1 : Number(a > b);
}

/** A hash over every file's name and bytes, in name order. */
export function versionOf(files: RenderedFiles): string {
  const hash = createHash('sha256');
  for (const [name, file] of files) {
    hash.update(name).update('\0').update(file.body).update('\0');
  }
  return hash.digest('hex').slice(0, VERSION_HEX_LENGTH);
}

function byteSizeOf(files: RenderedFiles): number {
  let total = 0;
  for (const file of files.values()) total += file.body.byteLength;
  return total;
}

export function manifestFor(
  version: string,
  files: RenderedFiles,
): ShapesManifest {
  const region: Record<string, string> = {};
  const counties: Record<string, string> = {};
  const cards: Record<string, string> = {};
  for (const name of files.keys()) {
    const path = `${version}/${name}`;
    const regionType = /^region-(.+)\.json$/.exec(name)?.[1];
    const countyFips = /^county-(.+)\.json$/.exec(name)?.[1];
    const cardFips = /^card-(.+)\.png$/.exec(name)?.[1];
    if (regionType) region[regionType] = path;
    else if (countyFips) counties[countyFips] = path;
    else if (cardFips) cards[cardFips] = path;
  }
  return {
    schema: 1,
    version,
    publishedAt: new Date().toISOString(),
    region,
    counties,
    // Additive: a reader that doesn't know cards ignores the key.
    ...(Object.keys(cards).length ? { cards } : {}),
  };
}
