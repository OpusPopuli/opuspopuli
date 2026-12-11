-- #1494: a jurisdiction's boundary may hold for a period. A redistricting
-- keeps the same districts under a new map (Proposition 50's AB 604
-- congressional map replaces the 2021 one on 2027-01-03), and both maps load
-- side by side: their rows share OCD ids, so a row's identity includes the
-- map it comes from.
--
-- Additive: three columns, every existing row keeping its meaning ('' and no
-- dates: one map, always in effect). The OCD id's unique key is re-keyed to
-- include the vintage; for every existing row it enforces what it did.
--
-- fips_code stays unique on its own: county_thresholds, county_adjacency,
-- election_dates and county_statistics reference it. A second map's rows
-- carry no FIPS code (AB 604's source has none), or a prefix of their own.
ALTER TABLE "jurisdictions"
    -- Which map the row comes from, e.g. 'ab-604'; '' where there is one.
    ADD COLUMN "vintage"     VARCHAR(40) NOT NULL DEFAULT '',
    -- The first day the boundary is in effect; NULL from the start.
    ADD COLUMN "valid_from"  DATE,
    -- The day it stops (exclusive); NULL indefinitely.
    ADD COLUMN "valid_until" DATE,
    ADD CONSTRAINT "jurisdictions_validity_order"
        CHECK ("valid_from" IS NULL OR "valid_until" IS NULL OR "valid_from" < "valid_until");

DROP INDEX "jurisdictions_ocd_id_key";
CREATE UNIQUE INDEX "jurisdictions_ocd_id_vintage_key"
    ON "jurisdictions" ("ocd_id", "vintage");
