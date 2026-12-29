/**
 * The #1641 migration rewrites stored ids to exactly the form the sync now
 * writes, so the next sync updates each row instead of inserting a second
 * one (the #1386 duplicate).
 *
 * These run the SHIPPED migration.sql and down.sql. globalSetup has already
 * applied the migration, so each case runs inside a transaction that is
 * rolled back: temp tables shadow the real ones (pg_temp is searched first),
 * and the audit table the real run created is moved aside, so the files run
 * as they would on a database that has never seen them. Nothing persists.
 *
 * `pg` sends each file as one simple-protocol query, which takes many
 * statements and `DO $$ … $$` blocks as they are written.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { qualifyExternalId } from '../../../src/apps/region/src/domains/region-external-id';
import { assertTestDatabase } from '../utils/db-cleanup';

const MIGRATION_DIR = join(
  __dirname,
  '../../../../../packages/relationaldb-provider/prisma/migrations/20261228120000_region_qualified_ids',
);
const sql = (file: string) => readFileSync(join(MIGRATION_DIR, file), 'utf8');

/** Only the columns the migration reads or writes. */
const SHADOW_TABLES = `
  CREATE SCHEMA hold_1641;
  ALTER TABLE migration_audit.external_id_rewrites_1641 SET SCHEMA hold_1641;
  CREATE TEMP TABLE region_plugins (name TEXT);
  CREATE TEMP TABLE representatives (id TEXT, external_id TEXT, region_id TEXT);
  CREATE TEMP TABLE meetings (id TEXT, external_id TEXT, region_id TEXT);
  CREATE TEMP TABLE minutes (id TEXT, external_id TEXT, body TEXT, date DATE);
  INSERT INTO region_plugins VALUES
    ('california'), ('california-napa'), ('california-sonoma');
`;

type Row = { id: string; external_id: string };

describe('#1641 region-qualified ids migration (integration)', () => {
  let client: Client;

  beforeAll(async () => {
    assertTestDatabase();
    client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
  });

  afterAll(async () => {
    await client.end();
  });

  beforeEach(async () => {
    await client.query('BEGIN');
    await client.query(SHADOW_TABLES);
  });

  afterEach(async () => {
    await client.query('ROLLBACK');
  });

  const ids = async (table: string): Promise<Record<string, string>> => {
    const { rows } = await client.query<Row>(
      `SELECT id, external_id FROM ${table} ORDER BY id`,
    );
    return Object.fromEntries(rows.map((r) => [r.id, r.external_id]));
  };

  /** Runs `body` inside a savepoint, so an expected failure can be inspected. */
  const failing = async (body: string): Promise<Error> => {
    await client.query('SAVEPOINT attempt');
    try {
      await client.query(body);
    } catch (error) {
      await client.query('ROLLBACK TO SAVEPOINT attempt');
      return error as Error;
    }
    throw new Error('expected the migration to fail');
  };

  it('rewrites ids to the form the sync now writes', async () => {
    await client.query(`
      INSERT INTO representatives VALUES
        ('r1', 'ca-assembly-22', 'california'),
        ('r2', 'california-napa-supervisor-1', 'california-napa'),
        ('r3', 'sonoma-district-1', 'california-sonoma'),
        ('r4', 'legacy-1', NULL);
      INSERT INTO meetings VALUES
        ('m1', 'assembly-health-2026-01-07', 'california'),
        ('m2', 'california-napa-bos-2026-01-06', 'california-napa'),
        ('m3', 'legacy-meeting', NULL);
      INSERT INTO minutes VALUES
        ('n1', 'california-napa-minutes-2026-01-06', 'BOS', '2026-01-06'),
        ('n2', 'california-minutes-2026-01-07', 'Assembly', '2026-01-07'),
        ('n3', 'elsewhere-minutes', 'X', '2026-01-08');
    `);

    await client.query(sql('migration.sql'));

    // The sync qualifies what the mapper emits: `assembly-22` for the URL
    // that once gave `ca-assembly-22` (pinned in domain-mapper.spec.ts).
    expect(await ids('representatives')).toEqual({
      r1: qualifyExternalId('california', 'assembly-22'),
      r2: qualifyExternalId('california-napa', 'california-napa-supervisor-1'),
      r3: qualifyExternalId('california-sonoma', 'sonoma-district-1'),
      r4: 'legacy-1',
    });
    expect(await ids('meetings')).toEqual({
      m1: qualifyExternalId('california', 'assembly-health-2026-01-07'),
      m2: 'california-napa-bos-2026-01-06',
      m3: 'legacy-meeting',
    });

    // The longest plugin name that prefixes the id wins.
    const { rows: minutes } = await client.query<{
      id: string;
      region_id: string | null;
    }>('SELECT id, region_id FROM minutes ORDER BY id');
    expect(minutes).toEqual([
      { id: 'n1', region_id: 'california-napa' },
      { id: 'n2', region_id: 'california' },
      { id: 'n3', region_id: null },
    ]);
  });

  it('restores every rewritten id with down.sql', async () => {
    await client.query(`
      INSERT INTO representatives VALUES
        ('r1', 'ca-assembly-22', 'california'),
        ('r3', 'sonoma-district-1', 'california-sonoma');
      INSERT INTO meetings VALUES ('m1', 'assembly-health-2026-01-07', 'california');
      INSERT INTO minutes VALUES ('n1', 'california-minutes-2026-01-07', 'A', '2026-01-07');
    `);
    const before = {
      reps: await ids('representatives'),
      meetings: await ids('meetings'),
    };

    await client.query(sql('migration.sql'));
    await client.query(sql('down.sql'));

    expect(await ids('representatives')).toEqual(before.reps);
    expect(await ids('meetings')).toEqual(before.meetings);
    const { rows } = await client.query(
      `SELECT column_name FROM information_schema.columns
        WHERE table_name = 'minutes' AND column_name = 'region_id'
          AND table_schema LIKE 'pg_temp%'`,
    );
    expect(rows).toHaveLength(0);
  });

  it('aborts, changing nothing, when a rewritten id is already taken', async () => {
    await client.query(`
      INSERT INTO representatives VALUES
        ('r1', 'ca-assembly-22', 'california'),
        ('r2', 'california-assembly-22', 'california');
    `);

    const error = await failing(sql('migration.sql'));

    expect(error.message).toMatch(/region-qualified id is already taken/);
    expect(await ids('representatives')).toEqual({
      r1: 'ca-assembly-22',
      r2: 'california-assembly-22',
    });
  });

  // Written by a sync that could not name its region. Qualified, they would
  // get an `unknown-` id no sync produces, and every one would be inserted
  // again on the next sync.
  it("aborts, changing nothing, on rows in region 'unknown'", async () => {
    await client.query(`
      INSERT INTO representatives VALUES
        ('r1', 'ca-assembly-22', 'unknown'),
        ('r2', 'ca-senate-4', 'california');
    `);

    const error = await failing(sql('migration.sql'));

    expect(error.message).toMatch(
      /1 representative\(s\) and 0 meeting\(s\) are in region 'unknown'/,
    );
    expect(await ids('representatives')).toEqual({
      r1: 'ca-assembly-22',
      r2: 'ca-senate-4',
    });
  });
});
