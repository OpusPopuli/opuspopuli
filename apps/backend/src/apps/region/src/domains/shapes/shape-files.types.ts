import type { JurisdictionTypeGQL } from '../models/jurisdiction.model';

/**
 * The published shape files' format (#1475, #1498): what ShapesPublisher
 * writes to public storage and the frontend reads (apps/frontend/lib/shapes
 * mirrors these). Ready-to-draw SVG path data the region sync built from
 * each layer's display geometry. A reader's district is never worked out
 * from these — that's the full boundaries, in PostGIS.
 *
 * Changing a field changes every file's bytes, and so the published version:
 * readers move to the new shape together when the manifest does.
 */

/** Where a shape's lines come from: shown beside the map. */
export interface ShapeSource {
  /** Layer or publisher name. */
  name: string;
  url: string;
  /** When the shapes were built from it; an ISO timestamp once serialized. */
  retrievedAt: Date;
}

/** One jurisdiction drawn in a frame. */
export interface MapShape {
  jurisdictionId: string;
  fipsCode: string | null;
  name: string;
  type: JurisdictionTypeGQL;
  /** SVG path data in the frame's viewBox units: `<path d>`. */
  path: string;
  /** Outlying parts (an offshore island), in the county's inset view box. */
  insetPath: string | null;
  source: ShapeSource;
}

/**
 * How well a county's district plan fits its outline, as shares of the
 * county's area. `bestEffort` when either passes the tolerance
 * (shape-quality BEST_EFFORT_TOLERANCE): draw with a note.
 */
export interface ShapeFit {
  /** Land no district covers. */
  gapShare: number;
  /** Land two or more districts both claim. */
  overlapShare: number;
  bestEffort: boolean;
}

/** One layer, drawn in the region's shared frame. */
export interface RegionShapes {
  /** [minX, minY, width, height]. */
  viewBox: number[];
  shapes: MapShape[];
}

/** One county's own drawing: its outline and its districts. */
export interface CountyShapes {
  fips: string;
  /** [minX, minY, width, height]. */
  viewBox: number[];
  outline: MapShape;
  /** Inside the county, clipped to its outline. Empty when none are loaded. */
  districts: MapShape[];
  /** Present when the county has far-off parts; draw each insetPath in it. */
  inset: { viewBox: number[] } | null;
  /** Null when the county has no districts to fit. */
  fit: ShapeFit | null;
}
