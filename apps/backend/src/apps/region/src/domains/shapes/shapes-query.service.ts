import { Injectable } from '@nestjs/common';
import { DbService, Prisma } from '@opuspopuli/relationaldb-provider';
import type { JurisdictionTypeGQL } from '../models/jurisdiction.model';
import type { CountyShapes, MapShape, RegionShapes } from './shape-files.types';
import { REGION_FRAME, countyFrameKey } from './shapes-builder.service';

const SHAPE_INCLUDE = {
  jurisdiction: {
    select: { id: true, name: true, type: true, fipsCode: true },
  },
} as const;

/**
 * A frame with every shape it draws, in a stable order — what both the
 * per-frame queries below and the publisher's one-query snapshot read.
 */
export const FRAME_INCLUDE = {
  jurisdiction: { select: { fipsCode: true } },
  shapes: {
    include: SHAPE_INCLUDE,
    orderBy: { jurisdictionId: 'asc' },
  },
} as const satisfies Prisma.ShapeFrameInclude;

export type FrameWithShapes = Prisma.ShapeFrameGetPayload<{
  include: typeof FRAME_INCLUDE;
}>;

/** A stored shape with the jurisdiction it draws, as Prisma returns it. */
type ShapeRow = FrameWithShapes['shapes'][number];

/**
 * Read side of the map shapes (#1475): turns the stored rows into the
 * published files' format (shape-files.types). ShapesPublisher (#1498) maps
 * a snapshot of every frame with the functions below; these per-frame
 * queries serve the builder's integration test and any one-off read.
 * Public geography only: built from government boundaries, never joined to
 * anything about a reader.
 */
@Injectable()
export class ShapesQueryService {
  constructor(private readonly db: DbService) {}

  /** The region frame's shapes of these types, or null before the first build. */
  async regionShapes(
    types: JurisdictionTypeGQL[],
  ): Promise<RegionShapes | null> {
    const frame = await this.db.shapeFrame.findUnique({
      where: { frameKey: REGION_FRAME },
      include: FRAME_INCLUDE,
    });
    return frame ? regionShapesOf(frame, types) : null;
  }

  /** One county's frame, or null when the county or its shapes don't exist. */
  async countyShapes(fips: string): Promise<CountyShapes | null> {
    const county = await this.db.jurisdiction.findFirst({
      where: { fipsCode: fips, type: 'COUNTY' },
      select: { id: true },
    });
    if (!county) return null;
    const frame = await this.db.shapeFrame.findUnique({
      where: { frameKey: countyFrameKey(county.id) },
      include: FRAME_INCLUDE,
    });
    return frame ? countyShapesOf(frame, fips) : null;
  }
}

/** The region frame's shapes of these types. */
export function regionShapesOf(
  frame: FrameWithShapes,
  types: readonly string[],
): RegionShapes {
  return {
    viewBox: frame.viewBox,
    shapes: frame.shapes
      .filter((s) => types.includes(s.jurisdiction.type))
      .map(toShape),
  };
}

/**
 * A county frame's drawing, or null when its outline is missing. The frame's
 * own county is the one it's keyed to (`jurisdictionId`).
 */
export function countyShapesOf(
  frame: FrameWithShapes,
  fips: string,
): CountyShapes | null {
  const outline = frame.shapes.find(
    (s) => s.jurisdictionId === frame.jurisdictionId,
  );
  if (!outline) return null;

  const districts = frame.shapes
    .filter((s) => s.jurisdictionId !== frame.jurisdictionId)
    .map(toShape)
    .sort((a, b) =>
      (a.fipsCode ?? a.name).localeCompare(b.fipsCode ?? b.name, undefined, {
        numeric: true,
      }),
    );
  return {
    fips,
    viewBox: frame.viewBox,
    inset:
      frame.insetViewBox.length === 4 ? { viewBox: frame.insetViewBox } : null,
    outline: toShape(outline),
    districts,
    fit: fitOf(frame),
  };
}

function fitOf(frame: FrameWithShapes): CountyShapes['fit'] {
  if (
    frame.bestEffort === null ||
    frame.gapShare === null ||
    frame.overlapShare === null
  ) {
    return null;
  }
  return {
    gapShare: frame.gapShare,
    overlapShare: frame.overlapShare,
    bestEffort: frame.bestEffort,
  };
}

function toShape(row: ShapeRow): MapShape {
  return {
    jurisdictionId: row.jurisdictionId,
    fipsCode: row.jurisdiction.fipsCode,
    name: row.jurisdiction.name,
    type: row.jurisdiction.type as JurisdictionTypeGQL,
    path: row.path,
    insetPath: row.insetPath,
    source: {
      name: row.sourceName,
      url: row.sourceUrl,
      retrievedAt: row.retrievedAt,
    },
  };
}
