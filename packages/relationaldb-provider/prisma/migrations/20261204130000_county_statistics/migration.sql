-- #1485: one row per county figure (plan §5.1). Adding a figure becomes a
-- region config entry, not a column, a service branch and a GraphQL field.
CREATE TABLE "county_statistics" (
  -- A county's FIPS code, or the state's two-digit code for its own row.
  "fips"            VARCHAR(20)  NOT NULL,
  -- A stable key, e.g. 'median_household_income', 'renter_share'.
  "metric"          VARCHAR(100) NOT NULL,
  -- What the figure describes, as the source labels it: '2020–2024 ACS 5-year'.
  "vintage"         VARCHAR(100) NOT NULL,
  -- The day that vintage ends or was published, so "latest" can be ordered.
  "as_of"           DATE         NOT NULL,
  "value"           NUMERIC      NOT NULL,
  -- ACS estimates carry one; shown beside the figure when it's large.
  "margin_of_error" NUMERIC,
  -- 'usd', 'percent', 'people', 'years', 'count'.
  "unit"            VARCHAR(20)  NOT NULL,
  -- The region data source that produced it, and what a reader follows.
  "source_id"       TEXT         NOT NULL,
  "source_name"     TEXT         NOT NULL,
  "source_url"      TEXT         NOT NULL,
  "retrieved_at"    TIMESTAMPTZ  NOT NULL,
  "created_at"      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  "updated_at"      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  -- A new vintage is a new row, so a figure's history survives a refresh.
  CONSTRAINT "county_statistics_pkey" PRIMARY KEY ("fips", "metric", "vintage"),
  CONSTRAINT "county_statistics_fips_fkey" FOREIGN KEY ("fips")
    REFERENCES "jurisdictions" ("fips_code") ON UPDATE CASCADE ON DELETE RESTRICT
);

-- The read: each metric's latest vintage for a county and for its state.
CREATE INDEX "county_statistics_fips_metric_as_of_idx"
  ON "county_statistics" ("fips", "metric", "as_of" DESC);
