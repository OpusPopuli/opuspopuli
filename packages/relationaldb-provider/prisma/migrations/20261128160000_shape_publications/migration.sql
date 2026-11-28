-- What this node has published of its map shapes (#1498).
--
-- The region worker writes each build's shapes to public storage as
-- content-addressed files under shapes/<version>/, then points
-- shapes/manifest.json at that version. Storage can't say which version is
-- newest (folder listings carry no timestamps), so this records it: the
-- publisher skips a version it already published, and prunes all but the
-- newest two so a reader mid-swap never loses the files it was sent to.
--
-- Additive: a new table, nothing existing changes. Public metadata only — a
-- content hash, a count and a time. Node-local (it describes this node's own
-- storage), so the corpus transfer does not move it.

CREATE TABLE "shape_publications" (
  "version"      TEXT        PRIMARY KEY,
  "file_count"   INTEGER     NOT NULL,
  "byte_size"    INTEGER     NOT NULL,
  "published_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "shape_publications_version_hex" CHECK ("version" ~ '^[0-9a-f]{16,64}$'),
  CONSTRAINT "shape_publications_counts" CHECK ("file_count" > 0 AND "byte_size" > 0)
);

CREATE INDEX "shape_publications_published_at_idx"
  ON "shape_publications" ("published_at" DESC);
