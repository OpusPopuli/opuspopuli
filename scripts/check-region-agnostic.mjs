#!/usr/bin/env node
/**
 * Check that the core names no region (#1499).
 *
 * ## Why this exists
 *
 * `opuspopuli` runs any region from its `@opuspopuli/regions` config alone:
 * region specifics belong in config, and data derived from them in the
 * database (owner direction, 2026-11-27). A state's name, a county's code or
 * a state's statute written into code or copy makes the core run one region,
 * and nothing says so until a second region is configured and gets the first
 * one's words.
 *
 * ## What it looks for
 *
 * In non-test source (`apps/**`, `packages/**`: TypeScript, and the
 * frontend's locale JSON), on lines that aren't comments:
 *
 *   - a US state's name, as a word: "California", "New York";
 *   - a region id, a state's name lowercased in quotes: 'california';
 *   - a county code in quotes, on a line about FIPS codes: "06097";
 *   - a state code assigned as a state: `state: "CA"`, `stateCode = 'CA'`;
 *   - a statute: a section sign and a section number (§9118), or
 *     "Elections Code". A plan's own sections (§4.6) aren't statutes.
 *
 * Comments are left alone, whole-line, trailing and block: naming a state to
 * explain a choice is fine. This is about behaviour and data. So is a font
 * named after a state (Georgia).
 *
 * ## The allowlist
 *
 * `scripts/region-agnostic-allow.json`: each entry is a file, a regex for
 * the line, and why it stays, with the issue that will remove it where one
 * should. National reference tables (every state, the same for every
 * region) and the operator's own legal terms stay. An entry that no longer
 * matches anything fails the check too, so the list only shrinks.
 *
 * Usage:
 *   node scripts/check-region-agnostic.mjs            # check the repo
 *   node scripts/check-region-agnostic.mjs --self-test
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ALLOW_FILE = join(ROOT, "scripts/region-agnostic-allow.json");

const STATES = [
  "Alabama",
  "Alaska",
  "Arizona",
  "Arkansas",
  "California",
  "Colorado",
  "Connecticut",
  "Delaware",
  "Florida",
  "Georgia",
  "Hawaii",
  "Idaho",
  "Illinois",
  "Indiana",
  "Iowa",
  "Kansas",
  "Kentucky",
  "Louisiana",
  "Maine",
  "Maryland",
  "Massachusetts",
  "Michigan",
  "Minnesota",
  "Mississippi",
  "Missouri",
  "Montana",
  "Nebraska",
  "Nevada",
  "New Hampshire",
  "New Jersey",
  "New Mexico",
  "New York",
  "North Carolina",
  "North Dakota",
  "Ohio",
  "Oklahoma",
  "Oregon",
  "Pennsylvania",
  "Rhode Island",
  "South Carolina",
  "South Dakota",
  "Tennessee",
  "Texas",
  "Utah",
  "Vermont",
  "Virginia",
  "Washington",
  "West Virginia",
  "Wisconsin",
  "Wyoming",
];

/** What names a region, each with what it is, for the report. */
export const RULES = [
  {
    kind: "state name",
    pattern: new RegExp(`\\b(?:${STATES.join("|")})\\b`),
    unless: /font-?family/i,
  },
  {
    kind: "region id",
    pattern: new RegExp(
      `["'\`](?:${STATES.map((s) => s.toLowerCase().replace(/ /g, "[-_ ]?")).join("|")})["'\`]`,
    ),
  },
  {
    kind: "county code",
    pattern: /["'`]\d{5}["'`]/,
    only: /fips/i,
  },
  {
    kind: "state code",
    pattern: /\bstate(?:Code)?\s*[:=]\s*["'`][A-Z]{2}["'`]/,
  },
  { kind: "statute", pattern: /§\s*\d{3,}|\bElections Code\b/ },
];

/** Source the core runs: not tests, fixtures, migrations or generated code. */
const INCLUDE =
  /^(apps|packages)\/.*\.(ts|tsx)$|^apps\/frontend\/locales\/.*\.json$/;
const EXCLUDE =
  /(^|\/)(__tests__|__fixtures__|e2e|migrations|generated|seeds?|dist)\/|\.(spec|test)\.tsx?$|\.d\.ts$|(^|\/)seed[^/]*\.ts$/;

/** A line that is only a comment, in TypeScript or JSX. */
const COMMENT = /^\s*(\/\/|\*|\{?\s*\/\*.*\*\/\s*\}?\s*$)/;
/** A comment after code: ` // …` (not the `//` of a URL). */
const TRAILING = /\s\/\/\s.*$/;
/** Where a block comment opens and doesn't close on the same line. */
const OPENS = /\/\*(?!.*\*\/)/;
const CLOSES = /\*\//;

/** Every match on one line of code (comments already set aside). */
export function scanLine(line) {
  if (COMMENT.test(line)) return [];
  const code = line.replace(TRAILING, "");
  return RULES.filter(
    (rule) =>
      rule.pattern.test(code) &&
      !(rule.unless && rule.unless.test(code)) &&
      (!rule.only || rule.only.test(code)),
  ).map((r) => r.kind);
}

/** The findings in a file's text, each with its line, outside comments. */
export function scanText(file, text) {
  let inBlock = false;
  return text.split("\n").flatMap((line, i) => {
    if (inBlock) {
      if (CLOSES.test(line)) inBlock = false;
      return [];
    }
    if (OPENS.test(line) && /^\s*\{?\s*\/\*/.test(line)) {
      inBlock = true;
      return [];
    }
    return scanLine(line).map((kind) => ({
      file,
      line: i + 1,
      kind,
      text: line,
    }));
  });
}

/** Whether an allowlist entry covers a finding. */
export function allows(entry, finding) {
  return (
    entry.file === finding.file && new RegExp(entry.match).test(finding.text)
  );
}

/**
 * The findings no entry allows, and the entries that allow nothing: a stale
 * entry fails too, so a fix takes its entry with it.
 */
export function check(findings, allowlist) {
  const unallowed = findings.filter(
    (f) => !allowlist.some((entry) => allows(entry, f)),
  );
  const stale = allowlist.filter(
    (entry) => !findings.some((f) => allows(entry, f)),
  );
  return { unallowed, stale };
}

function sourceFiles() {
  return execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" })
    .split("\n")
    .filter((f) => INCLUDE.test(f) && !EXCLUDE.test(f));
}

function run() {
  const allowlist = JSON.parse(readFileSync(ALLOW_FILE, "utf8")).allow;
  for (const entry of allowlist) {
    if (!entry.file || !entry.match || !entry.reason) {
      throw new Error(
        `region-agnostic-allow.json: every entry needs file, match and reason (${JSON.stringify(entry)})`,
      );
    }
  }
  const findings = sourceFiles().flatMap((file) =>
    scanText(file, readFileSync(join(ROOT, file), "utf8")),
  );
  const { unallowed, stale } = check(findings, allowlist);
  for (const f of unallowed) {
    console.error(
      `${f.file}:${f.line}: ${f.kind}: ${f.text.trim().slice(0, 160)}`,
    );
  }
  for (const entry of stale) {
    console.error(
      `scripts/region-agnostic-allow.json: allows nothing now, remove it: ${entry.file} /${entry.match}/`,
    );
  }
  if (unallowed.length > 0 || stale.length > 0) {
    console.error(
      `\n${unallowed.length} region-specific line(s) in the core, ${stale.length} stale allowlist entr(y/ies).` +
        "\nMove the region's words and data to its config, or read them from the active region (#1499)." +
        "\nOnly what is the same for every region, or the operator's own, belongs in the allowlist.",
    );
    process.exit(1);
  }
  console.log(
    `region-agnostic: ${findings.length} known finding(s), all allowed; nothing new.`,
  );
}

function selfTest() {
  const cases = [
    ['const label = "California State Assembly";', ["state name"]],
    ["  regionId: 'california',", ["region id"]],
    ['const DEFAULT_FIPS = "06097";', ["county code"]],
    ["  '23505': 'This record already exists.',", []],
    ["  fontFamily: \"'Georgia', serif\",", []],
    ["  label: `(plan 1439 §4.6)`,", []],
    ["  return 'Pacific/Honolulu'; // Hawaii", []],
    ['  state: "CA",', ["state code"]],
    ['"eyebrow": "Elections Code §9118"', ["statute"]],
    ["// California counties are loaded from config.", []],
    [" * the California Attorney General's summary", []],
    ['{/* "New York" in a comment */}', []],
    ['const n = "12345678";', []],
    ['const kind = "state";', []],
  ];
  let failed = 0;
  for (const [line, want] of cases) {
    const got = scanLine(line);
    const ok = want.every((k) => got.includes(k)) && got.length === want.length;
    if (!ok) {
      failed += 1;
      console.error(
        `self-test: ${JSON.stringify(line)} gave ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`,
      );
    }
  }
  const finding = {
    file: "a.ts",
    line: 1,
    kind: "state name",
    text: "California",
  };
  const { unallowed, stale } = check(
    [finding],
    [
      { file: "a.ts", match: "California", reason: "test" },
      { file: "b.ts", match: "Texas", reason: "test" },
    ],
  );
  if (unallowed.length !== 0 || stale.length !== 1) {
    failed += 1;
    console.error("self-test: the allowlist check is wrong");
  }
  const block = scanText(
    "a.tsx",
    "{/*\n  California in a block comment\n*/}\nconst x = 1;\n/**\n * Texas\n */",
  );
  if (block.length !== 0) {
    failed += 1;
    console.error(
      `self-test: a block comment was scanned: ${JSON.stringify(block)}`,
    );
  }
  if (failed > 0) process.exit(1);
  console.log(`region-agnostic self-test: ${cases.length + 1} cases pass.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--self-test")) selfTest();
  else run();
}
