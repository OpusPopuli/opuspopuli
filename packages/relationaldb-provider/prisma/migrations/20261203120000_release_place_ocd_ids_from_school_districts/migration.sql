-- #1526: release the OCD ids of the city rows a school district took over.
--
-- jurisdictions.fips_code is unique across types, and the Census numbers
-- places and school districts in separate series, so a school district
-- sharing a city's 7-digit code matched the city's row on every boundary
-- load and overwrote its name, type and geometry. Ten California rows were
-- created as cities (their OCD id names a place) and are school districts
-- now. The school layers now carry their own code prefix (region config),
-- and the loader never lets one type take over another's row. Clearing the
-- place OCD id from these rows lets the next load create each city afresh,
-- rather than match the school district by its stray OCD id.
--
-- A school district never has an OCD place id, so the condition is exact.
UPDATE "jurisdictions"
   SET "ocd_id" = NULL
 WHERE "type"::text LIKE 'SCHOOL\_DISTRICT\_%'
   AND "ocd_id" LIKE '%/place:%';
