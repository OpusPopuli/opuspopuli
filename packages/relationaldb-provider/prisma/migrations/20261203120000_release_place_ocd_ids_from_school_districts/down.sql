-- No rollback. The cleared ids were wrong for these rows (they name the
-- cities, not the school districts the rows are), and the next boundary
-- load writes them onto the cities' own rows. Restoring them would recreate
-- the collision.
SELECT 1;
