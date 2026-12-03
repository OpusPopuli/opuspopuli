-- Reverses 20261202120000_county_threshold_legal_basis.
ALTER TABLE "county_thresholds"
  DROP COLUMN IF EXISTS "legal_basis_url",
  DROP COLUMN IF EXISTS "legal_basis_citation";
