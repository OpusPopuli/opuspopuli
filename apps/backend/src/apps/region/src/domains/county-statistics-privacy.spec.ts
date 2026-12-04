/**
 * County figures are public; nothing may join them to a person (epic #1105,
 * criterion 9). Held by scanning the source, the backend's and the shared
 * packages': no file that reads or writes county_statistics also touches a
 * table keyed to a user.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** Every table that holds or links to a person, by SQL name and Prisma name. */
const PERSONAL = [
  ['users', 'user'],
  ['user_profiles', 'userProfile'],
  ['signal_profiles', 'signalProfile'],
  ['sensitive_profiles', 'sensitiveProfile'],
  ['user_events', 'userEvent'],
  ['user_logins', 'userLogin'],
  ['passkey_credentials', 'passkeyCredential'],
  ['user_sessions', 'userSession'],
  ['user_consents', 'userConsent'],
  ['user_addresses', 'userAddress'],
  ['email_correspondence', 'emailCorrespondence'],
  ['notification_preferences', 'notificationPreference'],
  ['abuse_reports', 'abuseReport'],
  ['user_jurisdictions', 'userJurisdiction'],
];

// The table, its Prisma model and the Jurisdiction relation field.
/** Relation fields that reach a person through an `include` or `select`. */
const RELATIONS = [
  'users',
  'user',
  'userJurisdictions',
  'userAddresses',
  'signalProfile',
  'signalProfiles',
];

const COUNTY_STATISTICS = /\bcounty_statistics\b|\bcountyStatistics?\b/;
// A table reached in SQL (FROM/JOIN/INTO/UPDATE) or through the Prisma client.
const personal = new RegExp(
  PERSONAL.flatMap(([table, model]) => [
    `\\b(?:FROM|JOIN|INTO|UPDATE)\\s+"?${table}"?\\b`,
    `\\.${model}\\.`,
  ])
    .concat(RELATIONS.map((r) => `\\b${r}\\s*:`))
    .join('|'),
  'i',
);

function sources(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === 'node_modules' || name === 'dist') return [];
    if (statSync(path).isDirectory()) return sources(path);
    return /\.ts$/.test(name) && !/\.spec\.ts$/.test(name) ? [path] : [];
  });
}

const repo = join(__dirname, '../../../../../../..');
const roots = [
  join(repo, 'apps/backend/src'),
  ...readdirSync(join(repo, 'packages')).map((p) =>
    join(repo, 'packages', p, 'src'),
  ),
];

describe('county statistics never meet personal data (#1485)', () => {
  const files = roots.flatMap(sources);

  it('scans the backend and the shared packages', () => {
    expect(files.some((f) => f.includes('county-statistics-query'))).toBe(true);
    expect(files.some((f) => f.includes('/packages/'))).toBe(true);
  });

  it('no source file touches both county_statistics and a personal table', () => {
    const both = files.filter((path) => {
      const text = readFileSync(path, 'utf8');
      return COUNTY_STATISTICS.test(text) && personal.test(text);
    });
    expect(both).toEqual([]);
  });

  it('would catch a join to a personal table', () => {
    const joined =
      'SELECT * FROM county_statistics cs JOIN user_addresses ua ON true';
    expect(COUNTY_STATISTICS.test(joined) && personal.test(joined)).toBe(true);
    const prisma =
      'db.countyStatistic.findMany(); db.signalProfile.findFirst()';
    expect(COUNTY_STATISTICS.test(prisma) && personal.test(prisma)).toBe(true);
    const include =
      'jurisdiction.findMany({ include: { countyStatistics: true, userJurisdictions: true } })';
    expect(COUNTY_STATISTICS.test(include) && personal.test(include)).toBe(
      true,
    );
  });
});
