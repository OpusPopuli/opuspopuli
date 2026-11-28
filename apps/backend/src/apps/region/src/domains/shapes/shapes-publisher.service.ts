import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { IStorageProvider } from '@opuspopuli/common';
import { DbService } from '@opuspopuli/relationaldb-provider';
import type { JurisdictionTypeGQL } from '../models/jurisdiction.model';
import { REGION_FRAME } from './shapes-builder.service';
import { ShapesQueryService } from './shapes-query.service';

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

/** Matches `shapes.args.ts`; a FIPS becomes part of a storage key. */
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
}

export interface ShapesPublishResult {
  skipped?: /** No storage provider, or one that can't take server uploads. */
    | 'no-storage'
    /** Nothing built yet. */
    | 'no-shapes'
    /** This exact version is already the newest published. */
    | 'up-to-date';
  version?: string;
  files: number;
  bytes: number;
  /** Old versions removed from storage this run. */
  pruned: number;
  /** Set by the caller when publishing threw. */
  error?: string;
}

/** File name → JSON body, in a stable order. */
type RenderedFiles = Map<string, string>;

/**
 * Publishes the built map shapes as static files (#1498), so the map reads
 * them from the edge instead of through the gateway:
 *
 *   shapes/<version>/region-<TYPE>.json   one per type in the region frame
 *   shapes/<version>/county-<fips>.json   one per county frame
 *   shapes/manifest.json                  names the current version
 *
 * `<version>` hashes the files' bytes, so a URL's content never changes and
 * the edge may keep it for a year. Files go up first and the manifest last,
 * so a reader never follows a manifest to a version still being written.
 *
 * The bodies are exactly what the region service's shape queries return, so
 * the frontend's types describe both. Public geography only.
 */
@Injectable()
export class ShapesPublisherService {
  private readonly logger = new Logger(ShapesPublisherService.name);
  /**
   * Overridden only by the integration test, which must not write into the
   * dev stack's real bucket: unlike Postgres, storage has no `_test` twin.
   */
  protected readonly bucket: string = SHAPES_BUCKET;

  constructor(
    private readonly db: DbService,
    private readonly query: ShapesQueryService,
    @Optional()
    @Inject('STORAGE_PROVIDER')
    private readonly storage: IStorageProvider | null,
  ) {}

  async publish(): Promise<ShapesPublishResult> {
    const none = { files: 0, bytes: 0, pruned: 0 };
    if (!this.storage?.putStream) return { ...none, skipped: 'no-storage' };

    const files = await this.render();
    if (!files) return { ...none, skipped: 'no-shapes' };
    const version = versionOf(files);
    const bytes = byteSizeOf(files);

    const latest = await this.db.shapePublication.findFirst({
      orderBy: { publishedAt: 'desc' },
      select: { version: true },
    });
    if (latest?.version === version) {
      return { ...none, skipped: 'up-to-date', version };
    }

    await this.upload(version, files);
    await this.record(version, files.size, bytes);
    const pruned = await this.prune();
    this.logger.log(
      `ShapesPublisher: published ${version} (${files.size} files, ${bytes} bytes); pruned ${pruned}.`,
    );
    return { version, files: files.size, bytes, pruned };
  }

  /** Every file of the current build, or null before the first build. */
  private async render(): Promise<RenderedFiles | null> {
    const types = await this.regionTypes();
    if (types.length === 0) return null;

    const files: RenderedFiles = new Map();
    for (const type of types) {
      const shapes = await this.query.regionShapes([type]);
      if (shapes) files.set(`region-${type}.json`, JSON.stringify(shapes));
    }
    for (const fips of await this.countyFipsCodes()) {
      const shapes = await this.query.countyShapes(fips);
      if (shapes) files.set(`county-${fips}.json`, JSON.stringify(shapes));
    }
    return files.size ? new Map([...files].sort(byName)) : null;
  }

  /** The types drawn in the region frame, in a stable order. */
  private async regionTypes(): Promise<JurisdictionTypeGQL[]> {
    const rows = await this.db.jurisdictionShape.findMany({
      where: { frameKey: REGION_FRAME },
      select: { jurisdiction: { select: { type: true } } },
    });
    const types = new Set(rows.map((r) => r.jurisdiction.type));
    return [...types].sort() as JurisdictionTypeGQL[];
  }

  /** Each county with a frame of its own. */
  private async countyFipsCodes(): Promise<string[]> {
    const frames = await this.db.shapeFrame.findMany({
      where: { jurisdictionId: { not: null } },
      select: { jurisdiction: { select: { fipsCode: true } } },
    });
    return frames
      .map((f) => f.jurisdiction?.fipsCode)
      .filter((f): f is string => !!f && SAFE_FIPS.test(f))
      .sort();
  }

  /** The version's files, then the manifest that points at them. */
  private async upload(version: string, files: RenderedFiles): Promise<void> {
    // A bucket that can't be made public would publish files nobody can
    // read; fail loudly rather than record a version as published.
    const ready =
      (await this.storage?.ensureBucket?.(this.bucket, false)) ?? true;
    if (!ready) throw new Error(`storage bucket ${this.bucket} unavailable`);

    for (const [name, body] of files) {
      await this.put(`${version}/${name}`, body, VERSION_MAX_AGE_SECONDS);
    }
    await this.put(
      MANIFEST_KEY,
      JSON.stringify(manifestFor(version, files)),
      MANIFEST_MAX_AGE_SECONDS,
    );
  }

  private async put(key: string, body: string, maxAge: number): Promise<void> {
    const bytes = Buffer.from(body, 'utf8');
    await this.storage!.putStream!(
      this.bucket,
      key,
      () => Readable.from([bytes]),
      {
        contentLength: bytes.byteLength,
        contentType: 'application/json',
        cacheMaxAgeSeconds: maxAge,
      },
    );
  }

  /**
   * Recorded after the manifest, so a failed upload is retried next run. The
   * region service and two workers all load at boot; when two publish the
   * same version at once, the second's insert is the duplicate, not an error.
   */
  private async record(
    version: string,
    fileCount: number,
    byteSize: number,
  ): Promise<void> {
    await this.db.shapePublication.upsert({
      where: { version },
      create: { version, fileCount, byteSize },
      update: { publishedAt: new Date() },
    });
  }

  /**
   * Remove every version but the newest {@link KEEP_VERSIONS}. A version
   * whose files won't delete keeps its row, so the next run tries again.
   */
  private async prune(): Promise<number> {
    const stale = await this.db.shapePublication.findMany({
      orderBy: { publishedAt: 'desc' },
      skip: KEEP_VERSIONS,
      select: { version: true },
    });
    let pruned = 0;
    for (const { version } of stale) {
      if (await this.removeVersion(version)) pruned += 1;
    }
    return pruned;
  }

  private async removeVersion(version: string): Promise<boolean> {
    try {
      const { files } = await this.storage!.listFiles(this.bucket, version);
      for (const file of files) {
        await this.storage!.deleteFile(this.bucket, file.key);
      }
      await this.db.shapePublication.delete({ where: { version } });
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `ShapesPublisher: could not prune ${version} (${message}); will retry.`,
      );
      return false;
    }
  }
}

function byName([a]: [string, string], [b]: [string, string]): number {
  return a < b ? -1 : Number(a > b);
}

/** A hash over every file's name and bytes, in name order. */
export function versionOf(files: RenderedFiles): string {
  const hash = createHash('sha256');
  for (const [name, body] of files) {
    hash.update(name).update('\0').update(body).update('\0');
  }
  return hash.digest('hex').slice(0, VERSION_HEX_LENGTH);
}

function byteSizeOf(files: RenderedFiles): number {
  let total = 0;
  for (const body of files.values()) total += Buffer.byteLength(body, 'utf8');
  return total;
}

export function manifestFor(
  version: string,
  files: RenderedFiles,
): ShapesManifest {
  const region: Record<string, string> = {};
  const counties: Record<string, string> = {};
  for (const name of files.keys()) {
    const path = `${version}/${name}`;
    const regionType = /^region-(.+)\.json$/.exec(name)?.[1];
    const countyFips = /^county-(.+)\.json$/.exec(name)?.[1];
    if (regionType) region[regionType] = path;
    else if (countyFips) counties[countyFips] = path;
  }
  return {
    schema: 1,
    version,
    publishedAt: new Date().toISOString(),
    region,
    counties,
  };
}
