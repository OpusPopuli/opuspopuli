-- #1497/#1496: the elections a region's voters face, from the source that
-- publishes them (a state's election calendar), with the deadlines that
-- source states. The Act band's "Next election" reads it; nothing derives a
-- deadline by arithmetic.
--
-- Calendar dates are DATE, not timestamps: an election day is a day in the
-- state's own time, and a midnight-UTC timestamp reads as the day before
-- anywhere west of Greenwich.
CREATE TABLE "election_dates" (
  "id"                    TEXT         NOT NULL,
  -- The state the election is in, by its two-digit FIPS code.
  "state_fips"            VARCHAR(2)   NOT NULL,
  -- A county special election's county; null for an election statewide.
  "fips"                  VARCHAR(20),
  "date"                  DATE         NOT NULL,
  -- e.g. 'primary', 'general', 'special', as the source handler classifies it.
  "kind"                  VARCHAR(50)  NOT NULL,
  -- The election's name as the source gives it.
  "name"                  TEXT         NOT NULL,
  "registration_deadline" DATE,
  "vbm_request_deadline"  DATE,
  "source_url"            TEXT         NOT NULL,
  "retrieved_at"          TIMESTAMPTZ  NOT NULL,
  "created_at"            TIMESTAMPTZ  NOT NULL DEFAULT now(),
  "updated_at"            TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT "election_dates_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "election_dates_fips_fkey" FOREIGN KEY ("fips")
    REFERENCES "jurisdictions" ("fips_code") ON UPDATE CASCADE ON DELETE RESTRICT
);

-- One row per election: a statewide one (fips null) is unique per state,
-- day and kind, as is each county's special election.
CREATE UNIQUE INDEX "election_dates_state_fips_date_kind_fips_key"
  ON "election_dates" ("state_fips", "date", "kind", "fips") NULLS NOT DISTINCT;

-- "The soonest election on or after today" for a state.
CREATE INDEX "election_dates_state_fips_date_idx"
  ON "election_dates" ("state_fips", "date");
