/**
 * Guards for #1510, so personal data can't reach the logs this way again.
 *
 * Every sign-in wrote the user's email to the users service log in plain
 * text. Two things had to be true for that, and each test here pins one:
 *
 * 1. No process installed a StructuredLogger as Nest's logger, so every
 *    `new Logger(...)` line skipped PII redaction, LOG_LEVEL and JSON. Every
 *    entry point must now install it before anything else runs.
 *    And the packages must share the backend's copy of @nestjs/common, or
 *    their Loggers are a different class the override never reaches.
 * 2. Call sites interpolated the email into the message. The vendored data
 *    scan finds exactly that (a personal-data field passed to a log, error or
 *    prompt), but reports it as medium, which the pre-push gate lets through.
 *    Here, any such finding outside tests and docs fails the suite.
 *
 * The same walk over entry points also pins #1601: each installs the crawler
 * identity, so no process fetches the public web as an anonymous `node`.
 */
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

const BACKEND_SRC = join(__dirname, '..', '..');

/** apps/backend/src/common/logging → the repository root. */
const REPO_ROOT = join(BACKEND_SRC, '..', '..', '..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    const isSource =
      entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts');
    return isSource ? [path] : [];
  });
}

describe('log hygiene (#1510)', () => {
  describe('every entry point installs the structured logger first', () => {
    // A service or worker `main.ts`, or an operator script that builds a
    // Nest context. Each starts a process whose every `new Logger(...)`
    // line must be redacted from the first one, including preflight's.
    // bootstrap.ts is the services' shared NestFactory.create, called from
    // their main.ts after the install; it is not an entry point itself.
    const SHARED_BOOTSTRAP = join(BACKEND_SRC, 'common', 'bootstrap.ts');
    const entryPoints = sourceFiles(BACKEND_SRC).filter(
      (file) =>
        file.endsWith('/main.ts') ||
        (file !== SHARED_BOOTSTRAP &&
          /NestFactory\.create(?:ApplicationContext)?\(/.test(
            readFileSync(file, 'utf8'),
          )),
    );

    it('finds the services, workers and scripts', () => {
      // Five services, three workers, the operator scripts. If this drops,
      // the walk is broken, not the code clean.
      expect(entryPoints.length).toBeGreaterThanOrEqual(8);
    });

    it.each(entryPoints.map((file) => [relative(BACKEND_SRC, file), file]))(
      '%s',
      (_name, file) => {
        const text = readFileSync(file, 'utf8');
        const install = text.indexOf('installStructuredLogger(');
        expect(install).toBeGreaterThan(-1);

        // #1601: before anything fetches, every request names us.
        const identity = text.indexOf('installCrawlerIdentity(');
        expect(identity).toBeGreaterThan(-1);

        // Before preflight and Nest, or their lines go out raw (and their
        // fetches anonymous).
        for (const start of [
          'runService(',
          'preflightAndLoad(',
          'NestFactory.',
        ]) {
          const at = text.indexOf(start);
          if (at > -1) {
            expect(install).toBeLessThan(at);
            expect(identity).toBeLessThan(at);
          }
        }
      },
    );
  });

  describe('every workspace package shares the backend’s @nestjs/common', () => {
    // `useLogger` overrides the Logger class of ONE copy of @nestjs/common. A
    // package that resolves another copy has its own Logger, never
    // overridden — on 2026-11-29 that was every package (11.1.17, and a
    // different class-validator peer), so SupabaseAuthProvider's lines went
    // out raw even with the logger installed. One copy, or none of this
    // holds: align the versions, or the `class-validator` pnpm override.
    const resolveFrom = (dir: string) =>
      realpathSync(require.resolve('@nestjs/common', { paths: [dir] }));

    const backendCopy = resolveFrom(BACKEND_SRC);
    const packagesDir = join(REPO_ROOT, 'packages');
    const packages = readdirSync(packagesDir).filter((name) =>
      existsSync(join(packagesDir, name, 'node_modules', '@nestjs', 'common')),
    );

    it('finds the packages that use it', () => {
      expect(packages.length).toBeGreaterThan(0);
    });

    it.each(packages)('%s', (name) => {
      expect(resolveFrom(join(packagesDir, name))).toBe(backendCopy);
    });
  });

  describe('no personal data is passed to a log, error or prompt', () => {
    interface Finding {
      rule: string;
      file: string;
      line: number;
      location: string;
      sink?: string;
      excerpt: string;
    }

    /** Tests and docs may name a field; they don't run in a service. */
    const NOT_SHIPPED =
      /(^|\/)(__tests__|__mocks__|__fixtures__|test|tests)\/|\.(spec|test)\.[a-z]+$|\.(md|mdx|txt)$/i;

    function scanRepo(): Finding[] {
      const root = REPO_ROOT;
      const dir = mkdtempSync(join(tmpdir(), 'data-scan-'));
      const evidence = join(dir, 'evidence.json');
      try {
        const r = spawnSync(
          process.execPath,
          [
            '--experimental-strip-types',
            'scripts/data-scan.ts',
            '--all',
            '--evidence',
            evidence,
          ],
          { cwd: root, encoding: 'utf8' },
        );
        // Exit 1 is also "blocked", which still writes evidence; anything
        // else means the scan did not run, and a scan that didn't run is
        // not a clean one.
        if (r.status !== 0 && r.status !== 1) {
          throw new Error(`data-scan did not run: ${r.stderr}`);
        }
        return (
          JSON.parse(readFileSync(evidence, 'utf8')) as { findings: Finding[] }
        ).findings;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }

    it('finds no personal-data field reaching a sink in shipped code', () => {
      const leaks = scanRepo()
        .filter((f) => f.location === 'sink' && f.rule.startsWith('sink:'))
        .filter((f) => !NOT_SHIPPED.test(f.file))
        .map((f) => `${f.file}:${f.line} ${f.rule} (${f.sink}) ${f.excerpt}`);

      // Log the record's id instead. If a finding is a false positive, add it
      // to .sdlc/data-scan-allow.yaml with a reason, not here.
      expect(leaks).toEqual([]);
    }, 60_000);
  });
});
