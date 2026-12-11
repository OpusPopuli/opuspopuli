-- Rollback for #1494. A second map's rows would collide under the old keys,
-- so they go first, with the reader links to them.
DELETE FROM "user_jurisdictions" uj
    USING "jurisdictions" j
    WHERE uj."jurisdiction_id" = j."id" AND j."vintage" <> '';
DELETE FROM "jurisdiction_shapes" s
    USING "jurisdictions" j
    WHERE s."jurisdiction_id" = j."id" AND j."vintage" <> '';
DELETE FROM "jurisdictions" WHERE "vintage" <> '';

DROP INDEX "jurisdictions_ocd_id_vintage_key";
CREATE UNIQUE INDEX "jurisdictions_ocd_id_key" ON "jurisdictions" ("ocd_id");

ALTER TABLE "jurisdictions"
    DROP CONSTRAINT "jurisdictions_validity_order",
    DROP COLUMN "valid_until",
    DROP COLUMN "valid_from",
    DROP COLUMN "vintage";
