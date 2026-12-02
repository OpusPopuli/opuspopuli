-- The law each county threshold is computed under (#1113).
--
-- The county page and its share image cite the statute behind the signature
-- requirement. The region declares it on its vote-total source
-- (`legalBasis` in @opuspopuli/regions), and the threshold sync stores it on
-- each row beside source_url, so the platform carries no state's law in its
-- own code.
--
-- Additive: two nullable columns. Public data only. No backfill: the next
-- threshold sync fills them, and until then the citation is left out.

ALTER TABLE "county_thresholds"
  ADD COLUMN "legal_basis_citation" TEXT,
  ADD COLUMN "legal_basis_url" TEXT;
