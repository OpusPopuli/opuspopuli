-- Rollback for 20261128120000_shape_insets (opuspopuli#1498).
-- Inset-only rows would violate the original CHECK, so they go first; the
-- next shapes build redraws them without insets.
DELETE FROM "jurisdiction_shapes" WHERE "path" = '';
ALTER TABLE "jurisdiction_shapes" DROP CONSTRAINT "jurisdiction_shapes_path_nonempty";
ALTER TABLE "jurisdiction_shapes"
  ADD CONSTRAINT "jurisdiction_shapes_path_nonempty" CHECK ("path" <> '');
ALTER TABLE "jurisdiction_shapes" DROP COLUMN IF EXISTS "inset_path";
ALTER TABLE "shape_frames" DROP CONSTRAINT IF EXISTS "shape_frames_inset_view_box_len";
ALTER TABLE "shape_frames" DROP COLUMN IF EXISTS "inset_view_box";
