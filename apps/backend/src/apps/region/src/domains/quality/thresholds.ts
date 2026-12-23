/**
 * Every threshold the region quality checks apply (#1617, D2), each with
 * why it is set where it is and the UAT measurement it came from. Tuned
 * against the backtest in docs/plans/1617-region-quality-scorecard.md; a
 * change here belongs in that plan's backtest section too.
 *
 * Platform values, not region data: no county is named here, and a county
 * that legitimately misses a bar declares a gap in its own config (D4).
 */
export interface Threshold {
  readonly value: number;
  /** Why this value: what a reader loses on the wrong side of it. */
  readonly reason: string;
  /** What UAT showed when it was set (2026-12-20, 10 counties + the state). */
  readonly measured: string;
}

export const THRESHOLDS = {
  /** Representatives: share of members with a photo, below which WARN. */
  photoShare: {
    value: 0.8,
    reason:
      'A board page without faces is still usable; most missing photos are a mapping miss.',
    measured:
      '7 of 10 counties at 5/5; Contra Costa, Marin and Napa at 0/5 (Contra Costa declares a photos gap).',
  },

  /** Bios: a run longer than this many words without a sentence end. */
  bioRunWords: {
    value: 80,
    reason:
      'Prose ends a sentence well inside 80 words; a page dump (#1612) or markup does not.',
    measured:
      'Real scraped bios: longest run 150 words (a committee list), most under 70.',
  },

  /** Bios: share of a bio's words in such runs, above which it is not prose. */
  bioRunShare: {
    value: 0.5,
    reason:
      'A real bio may hold one long list; a text dump is almost all one run.',
    measured: 'Every real scraped bio at or below 0.33 (35 bios, 5 regions).',
  },

  /** Meetings: no meeting within this many days, FAIL. */
  meetingRecencyDays: {
    value: 60,
    reason:
      'Boards meet at least monthly outside a summer or winter recess; two months of nothing is a broken source.',
    measured:
      'Every enabled county had a meeting in the 12 days before 2026-12-20.',
  },

  /** Meetings: a sync that loses more than this share of meetings, FAIL. */
  meetingCountDrop: {
    value: 0.5,
    reason:
      'Meetings are history and only grow; losing half is a source change, not a quiet month.',
    measured: 'No sync has lost meetings on UAT.',
  },

  /** Meetings: share of the last 12 months' meetings with an agenda, WARN. */
  agendaShare: {
    value: 0.8,
    reason:
      'An agenda is how a reader learns what will be decided; a recent meeting without one is a gap.',
    measured:
      'Last 12 months: 81–100% in 9 counties; Solano 36 of 73 (49%), to backtest.',
  },

  /** Meetings: the window the agenda share is measured over, in days. */
  agendaWindowDays: {
    value: 365,
    reason:
      'Older history predates many counties putting agendas online (San Mateo: none before 2017).',
    measured: 'San Mateo 299 of 549 overall, all since mid-2017.',
  },

  /**
   * Meetings: nothing posted ahead and no meeting for this many days, WARN.
   * The early warning before `meetingRecencyDays` fails.
   */
  upcomingGraceDays: {
    value: 42,
    reason:
      'Between meetings, nothing posted ahead is normal: agendas go up days before (the Brown Act asks 72 hours). Past the longest normal gap plus a week, the next one should be posted.',
    measured:
      'Backtest 2026-12-21: longest gap between meetings in the last year 20–36 days per county (Mendocino 36); 8 of 10 counties had nothing posted ahead, every one with a meeting in the last 14 days. Measured as "next within 30 days" it warned in all 8.',
  },

  /** Measures: text shorter than this, FAIL: nothing was read. */
  measureTextMin: {
    value: 500,
    reason:
      'Under 500 characters is a heading or a cover sheet, not a measure a reader can weigh.',
    measured:
      'Shortest stored measure text 537 characters (Sacramento); none under 500.',
  },

  /** Measures: text under this share of the region's median, WARN. */
  measureTextMedianShare: {
    value: 0.25,
    reason:
      'A packet read only in part (#1615) is a fraction of its siblings; a real short measure is rarer.',
    measured:
      "#1615's partial reads were 3–14% of Alameda's median; 9 measures under 25% elsewhere, to backtest.",
  },

  /** Measures: the fewest measures a median is taken over. */
  measureMedianMinCount: {
    value: 3,
    reason: 'A median of one or two measures says nothing about either.',
    measured: 'Every county with measures had 8 or more.',
  },
} as const satisfies Record<string, Threshold>;
