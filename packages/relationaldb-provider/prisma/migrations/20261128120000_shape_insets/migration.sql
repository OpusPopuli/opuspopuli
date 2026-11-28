-- Insets for a county's outlying parts (#1498).
--
-- Framing a county with a far-off island — San Francisco's Farallones,
-- Ventura's San Nicolas — squeezes the county itself into a corner. The
-- shapes step now frames the main body and draws parts far from it in an
-- inset with its own view box, by a general rule (distance relative to the
-- main body's size), not per county.
--
-- Additive: two nullable columns. One CHECK is relaxed, not dropped: a
-- shape must still have something to draw, but a district lying wholly in
-- the inset has an empty main path and a non-empty inset path.

ALTER TABLE "shape_frames" ADD COLUMN "inset_view_box" INTEGER[];
ALTER TABLE "shape_frames"
  ADD CONSTRAINT "shape_frames_inset_view_box_len"
  CHECK ("inset_view_box" IS NULL OR array_length("inset_view_box", 1) = 4);

ALTER TABLE "jurisdiction_shapes" ADD COLUMN "inset_path" TEXT;
ALTER TABLE "jurisdiction_shapes" DROP CONSTRAINT "jurisdiction_shapes_path_nonempty";
ALTER TABLE "jurisdiction_shapes"
  ADD CONSTRAINT "jurisdiction_shapes_path_nonempty"
  CHECK ("path" <> '' OR COALESCE("inset_path", '') <> '');
