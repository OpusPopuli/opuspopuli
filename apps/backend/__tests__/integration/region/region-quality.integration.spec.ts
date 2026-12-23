/**
 * Region quality facts (#1617), against a real `postgres_test`.
 *
 * The checks are pure and unit-tested; what only Postgres can prove is the
 * facts they read: districts keyed by the county layer's prefix and held to
 * the map in effect, meeting windows over a timestamp column, measure text
 * lengths, each layer's shapes, and the latest read of each finance source.
 * A mocked Prisma would prove the mapping runs, not that these select right.
 */

import { DbService } from '@opuspopuli/relationaldb-provider';
import { QualityAggregatesService } from '../../../src/apps/region/src/domains/quality/quality-aggregates.service';
import {
  isUnexplainedFail,
  runQualityChecks,
} from '../../../src/apps/region/src/domains/quality/checks';
import { QualityRecorderService } from '../../../src/apps/region/src/domains/quality/quality-recorder.service';
import { QualityScorecardService } from '../../../src/apps/region/src/domains/quality/quality-scorecard.service';
import { DataType } from '@opuspopuli/common';
import type { Gauge } from 'prom-client';
import { cleanDatabase, disconnectDatabase, getDbService } from '../utils';

const NOW = new Date('2026-12-20T12:00:00Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const day = (n: number) => new Date(NOW.getTime() + n * DAY_MS);

const STATE = 'test-state';
const COUNTY = 'test-state-county';
const PREFIX = 'sup-99001-';
const FINANCE_A = 'https://finance.example/a';
const FINANCE_B = 'https://finance.example/b';

const BIO =
  'Supervisor Ann Lee was elected to the Board of Supervisors in 2022. ' +
  'She served eight years on the city council, two as mayor, and taught ' +
  'in the county’s public schools before that.';

describe('region quality facts (#1617, real DB)', () => {
  let db: DbService;
  let service: QualityAggregatesService;

  beforeAll(async () => {
    db = await getDbService();
    service = new QualityAggregatesService(db);
  });

  beforeEach(async () => {
    await cleanDatabase();
  });

  afterAll(async () => {
    await disconnectDatabase();
  });

  async function plugins(countyConfig: Record<string, unknown>) {
    await db.regionPlugin.create({
      data: {
        name: STATE,
        displayName: 'Test State',
        version: '1',
        enabled: true,
        fipsCode: '99',
        config: {
          regionId: STATE,
          dataSources: [],
          bioNoisePatterns: ['^Latest Updates'],
        } as never,
      },
    });
    await db.regionPlugin.create({
      data: {
        name: COUNTY,
        displayName: 'Test County',
        version: '1',
        enabled: true,
        fipsCode: '99001',
        parentRegionId: STATE,
        config: { regionId: COUNTY, ...countyConfig } as never,
      },
    });
  }

  const SOURCES = [
    { url: 'https://county.example/meetings', dataType: 'meetings' },
    {
      url: 'https://county.example/board',
      dataType: 'representatives',
      gaps: [{ field: 'photos', reason: 'not-found', checkedOn: '2026-12-20' }],
    },
    { url: 'https://county.example/measures', dataType: 'propositions' },
    { url: FINANCE_A, dataType: 'campaign_finance' },
    { url: FINANCE_B, dataType: 'campaign_finance' },
  ];

  const BOUNDARIES = {
    ocdIdPrefix: 'ocd-division/country:us/state:zz/county:test',
    geoportalLayers: [
      {
        url: 'https://gis.example/FeatureServer/0',
        outFields: 'District',
        jurisdictionType: 'COUNTY_SUPERVISOR_DISTRICT',
        level: 'COUNTY',
        nameField: 'District',
        fipsPrefix: PREFIX,
      },
    ],
  };

  async function district(
    n: number,
    opts: { shape?: boolean; validUntil?: Date } = {},
  ) {
    const row = await db.jurisdiction.create({
      data: {
        name: `Test County Supervisorial District ${n}`,
        type: 'COUNTY_SUPERVISOR_DISTRICT',
        level: 'COUNTY',
        stateCode: 'ZZ',
        fipsCode: `${PREFIX}${n}${opts.validUntil ? '-old' : ''}`,
        validUntil: opts.validUntil,
      },
    });
    if (opts.shape ?? true) {
      await db.$executeRaw`
        UPDATE jurisdictions
           SET boundary = ST_Multi(ST_MakeEnvelope(${n}, 0, ${n + 1}, 1, 4326))::geography
         WHERE id = ${row.id}
      `;
    }
    return row.id;
  }

  async function supervisor(n: number, bio: string | null = BIO) {
    return db.representative.create({
      data: {
        externalId: `${COUNTY}-sup-${n}`,
        regionId: COUNTY,
        name: `Member ${n}`,
        chamber: 'Board of Supervisors',
        district: String(n),
        photoUrl: n === 1 ? 'https://county.example/1.jpg' : null,
        contactInfo:
          n === 2 ? { offices: [{ name: 'Main', phone: '555-0102' }] } : {},
        bio,
        bioSource: bio ? 'scraped' : null,
      },
    });
  }

  async function meeting(id: string, scheduledAt: Date, agenda: boolean) {
    await db.meeting.create({
      data: {
        externalId: id,
        title: id,
        body: 'Board of Supervisors',
        scheduledAt,
        regionId: COUNTY,
        agendaUrl: agenda ? `https://county.example/${id}.pdf` : null,
      },
    });
  }

  async function measure(
    letter: string,
    fullText: string | null,
    dated = true,
  ) {
    const row = await db.proposition.create({
      data: {
        externalId: `${COUNTY}-measure-${letter}`,
        title: `Measure ${letter}`,
        summary: `Measure ${letter}`,
        fullText,
        regionPluginName: COUNTY,
        electionDate: dated ? new Date('2026-11-03') : null,
      },
    });
    return row.id;
  }

  async function financeRead(url: string, at: Date, items: number) {
    await db.pipelineExecution.create({
      data: {
        regionId: COUNTY,
        sourceUrl: url,
        dataType: 'campaign_finance',
        executedAt: at,
        itemsExtracted: items,
        status: 'completed',
        success: true,
      },
    });
  }

  it('gathers a county’s facts from every table, scoped to the county', async () => {
    await plugins({ dataSources: SOURCES, boundarySources: BOUNDARIES });
    for (const n of [1, 2, 3]) await district(n);
    // A map no longer in effect is not the county's map today.
    await district(3, { validUntil: day(-30) });
    const members = await Promise.all([1, 2, 3].map((n) => supervisor(n)));
    await meeting('m-old', day(-400), false);
    await meeting('m-past', day(-10), true);
    await meeting('m-past-2', day(-40), false);
    await meeting('m-next', day(12), false);
    await measure('a', 'x'.repeat(30_000));
    const undated = await measure('b', 'x'.repeat(28_000), false);
    await measure('c', null);
    // Each finance source's latest read counts: B's empty re-read replaces
    // its earlier 40, A's 7 stands.
    await financeRead(FINANCE_A, day(-3), 7);
    await financeRead(FINANCE_B, day(-9), 40);
    await financeRead(FINANCE_B, day(-2), 0);
    // Another region's rows are not this county's.
    await db.representative.create({
      data: {
        externalId: 'other-sup-1',
        regionId: 'other-county',
        name: 'Other',
        chamber: 'Board of Supervisors',
        district: '1',
      },
    });

    const facts = await service.factsFor(COUNTY, { now: NOW });

    expect(facts).toMatchObject({
      regionId: COUNTY,
      isCounty: true,
      financeItems: 7,
      meetings: {
        total: 4,
        lastPastAt: day(-10),
        nextAt: day(12),
        recentTotal: 2,
        recentWithAgenda: 1,
        previousTotal: null,
      },
      boundaryLayers: [
        { layer: `COUNTY_SUPERVISOR_DISTRICT:${PREFIX}`, withShape: 4 },
      ],
    });
    expect(facts!.members.map((m) => m.id).sort()).toEqual(
      members.map((m) => m.id).sort(),
    );
    expect(facts!.members.find((m) => m.district === '1')?.hasPhoto).toBe(true);
    expect(facts!.members.find((m) => m.district === '2')?.hasContact).toBe(
      true,
    );
    expect(facts!.districts!.map((d) => [d.district, d.hasShape])).toEqual([
      ['1', true],
      ['2', true],
      ['3', true],
    ]);
    expect(facts!.measures.map((m) => m.textLength)).toEqual([
      30_000, 28_000, 0,
    ]);
    expect(facts!.measures.find((m) => m.id === undated)?.hasElectionDate).toBe(
      false,
    );
    expect([...facts!.declarations.gaps]).toEqual(['representatives:photos']);
    // Compiled as the sync compiles them, for a bio that keeps paragraphs.
    expect(facts!.bioNoisePatterns?.map(String)).toEqual([
      String.raw`/^Latest\s+Updates/is`,
    ]);
  });

  it('feeds the checks: an empty seat and a blank measure fail, photos are explained', async () => {
    await plugins({ dataSources: SOURCES, boundarySources: BOUNDARIES });
    for (const n of [1, 2, 3]) await district(n);
    await supervisor(1);
    await supervisor(2);
    await meeting('m-past', day(-10), true);
    await meeting('m-next', day(12), true);
    for (const letter of ['a', 'b', 'c'])
      await measure(letter, 'x'.repeat(9_000));
    const blank = await measure('d', 'Measure D');
    await financeRead(FINANCE_A, day(-3), 7);

    const findings = runQualityChecks(
      (await service.factsFor(COUNTY, { now: NOW }))!,
    );

    const unexplained = findings.filter(isUnexplainedFail);
    expect(unexplained.map((f) => f.checkId)).toEqual([
      'representatives.members',
      'propositions.text',
    ]);
    expect(
      findings.find((f) => f.checkId === 'propositions.text')?.sampleIds,
    ).toEqual([blank]);
    expect(
      findings.find((f) => f.checkId === 'representatives.photos'),
    ).toMatchObject({ status: 'WARN', explainedBy: 'representatives:photos' });
  });

  it('reports a county with no district map, explained by its declared gap', async () => {
    await plugins({
      dataSources: [
        {
          url: 'https://county.example/board',
          dataType: 'representatives',
          gaps: [
            {
              field: 'districtBoundaries',
              reason: 'not-found',
              checkedOn: '2026-12-20',
            },
          ],
        },
      ],
    });
    await supervisor(1);

    const facts = await service.factsFor(COUNTY, { now: NOW });
    const map = runQualityChecks(facts!).find(
      (f) => f.checkId === 'boundaries.district-map',
    );

    expect(facts!.districts).toBeNull();
    expect(map).toMatchObject({
      status: 'FAIL',
      explainedBy: 'representatives:districtBoundaries',
    });
  });

  describe('after a meetings sync (#1617, subtask 2)', () => {
    async function finishedJob(
      finishedAt: Date,
      entries: Record<string, unknown>[],
      dataTypes = ['meetings'],
      regionId: string | null = null,
    ) {
      const row = await db.pipelineJob.create({
        data: {
          bullmqJobId: `job-${finishedAt.getTime()}-${regionId ?? 'all'}`,
          triggerSource: 'cron',
          regionId,
          dataTypes,
          status: 'succeeded',
          finishedAt,
          result: entries as never,
        },
      });
      return row.id;
    }

    const meetingsEntry = (regionId: string, meetingTotal?: number) => ({
      regionId,
      dataType: 'meetings',
      ...(meetingTotal !== undefined && { meetingTotal }),
    });

    it('holds the count to the total the region’s last meetings sync left', async () => {
      await plugins({ dataSources: SOURCES, boundarySources: BOUNDARIES });
      for (const n of [1, 2, 3, 4]) {
        await meeting(`m-${n}`, day(-n * 7), true);
      }
      // The newest earlier total for this county is 10, from its own cron
      // job; the older 4, the other county's 99, a job run for another
      // region and this job's own entry are not it.
      await finishedJob(day(-30), [meetingsEntry(COUNTY, 4)]);
      await finishedJob(
        day(-1),
        [meetingsEntry(COUNTY, 77)],
        ['meetings'],
        'other-county',
      );
      await finishedJob(
        day(-2),
        [meetingsEntry('other-county', 99), meetingsEntry(COUNTY, 10)],
        ['meetings'],
        COUNTY,
      );
      await finishedJob(day(-1), [meetingsEntry(COUNTY)]);
      await finishedJob(
        day(-1),
        [{ regionId: COUNTY, dataType: 'bills' }],
        ['bills'],
      );
      const current = await finishedJob(day(0), [meetingsEntry(COUNTY, 1)]);
      const gauge = { set: jest.fn() };
      const recorder = new QualityRecorderService(
        service,
        db,
        gauge as unknown as Gauge<string>,
      );

      const [checked] = await recorder.annotate(
        [
          {
            regionId: COUNTY,
            dataType: DataType.MEETINGS,
            itemsProcessed: 4,
            itemsCreated: 0,
            itemsUpdated: 4,
            itemsSkipped: 0,
            errors: [],
            syncedAt: NOW,
          },
        ],
        current,
      );

      expect(checked.meetingTotal).toBe(4);
      expect(
        checked.qualityFindings!.find((f) => f.checkId === 'meetings.count'),
      ).toMatchObject({ status: 'FAIL', measured: 0.4, threshold: 0.5 });

      // The job closes with the checked result, and the scorecard shows the
      // drop that sync recorded: the two never disagree (D1).
      await db.pipelineJob.update({
        where: { id: current },
        data: { result: [checked] as never, finishedAt: day(0) },
      });
      const [card] = await new QualityScorecardService(service, db).scorecards(
        COUNTY,
        NOW,
      );

      expect(card.passesGate).toBe(false);
      expect(
        card.areas
          .find((a) => a.area === 'meetings')
          ?.findings.find((f) => f.checkId === 'meetings.count'),
      ).toMatchObject({ status: 'FAIL', measured: 0.4 });
    });
  });

  it('scores every enabled region when none is named, and none that is disabled', async () => {
    await plugins({ dataSources: SOURCES, boundarySources: BOUNDARIES });
    await db.regionPlugin.update({
      where: { name: STATE },
      data: { enabled: false },
    });

    const cards = await new QualityScorecardService(service, db).scorecards(
      undefined,
      NOW,
    );

    expect(cards.map((c) => [c.regionId, c.isCounty])).toEqual([
      [COUNTY, true],
    ]);
  });

  it('answers null for a region with no plugin', async () => {
    expect(await service.factsFor('no-such-region', { now: NOW })).toBeNull();
  });
});
