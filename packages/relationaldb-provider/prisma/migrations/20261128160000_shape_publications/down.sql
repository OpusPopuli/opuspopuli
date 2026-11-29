-- Rollback for 20261128160000_shape_publications (opuspopuli#1498).
-- Files already in storage stay; the next publish re-records the version it
-- finds current.
DROP TABLE IF EXISTS "shape_publications";
