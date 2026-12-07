/**
 * Cached reads keep their dates (#1525), against a real `postgres_test` and
 * a cache that really stores, as production's does. Each list is read twice:
 * the second answer comes from the cache, and its non-null dates must still
 * be dates the `DateTime` scalar serializes rather than nulls it rejects.
 */

import { createHash } from 'node:crypto';
import { GraphQLISODateTime } from '@nestjs/graphql';
import { MemoryCache } from '@opuspopuli/common';
import { DbService } from '@opuspopuli/relationaldb-provider';
import { RegionQueryService } from '../../../src/apps/region/src/domains/region-query.service';
import { RegionCacheService } from '../../../src/apps/region/src/domains/region-cache.service';
import { cleanDatabase, disconnectDatabase, getDbService } from '../utils';

const serialize = (value: unknown) => GraphQLISODateTime.serialize(value);

describe('cached reads keep their dates (#1525, real DB)', () => {
  let db: DbService;
  let query: RegionQueryService;

  beforeAll(async () => {
    db = await getDbService();
  });

  beforeEach(async () => {
    await cleanDatabase();
    // A fresh store each test, with a TTL, as production runs.
    query = new RegionQueryService(
      db,
      new RegionCacheService(
        new MemoryCache<string>({ ttlMs: 60_000, maxSize: 50 }),
      ),
    );
  });

  afterAll(async () => {
    await disconnectDatabase();
  });

  /** A list read twice: the first from the database, the second cached. */
  async function twice<T>(read: () => Promise<T>): Promise<[T, T]> {
    const first = await read();
    const second = await read();
    return [first, second];
  }

  it('meetings: scheduledAt, createdAt and updatedAt', async () => {
    await db.meeting.create({
      data: {
        externalId: 'example-board-2027-01-05',
        title: 'Board of Supervisors',
        body: 'Board of Supervisors',
        scheduledAt: new Date('2027-01-05T17:00:00Z'),
      },
    });
    const [first, second] = await twice(() => query.getMeetings(0, 10));
    const [cached] = second.items;
    for (const field of ['scheduledAt', 'createdAt', 'updatedAt'] as const) {
      expect(cached[field]).toBeInstanceOf(Date);
      expect(serialize(cached[field])).toBe(serialize(first.items[0][field]));
    }
  });

  it('propositions: createdAt, updatedAt, and a nullable electionDate kept', async () => {
    await db.proposition.create({
      data: {
        externalId: 'example-measure-a',
        title: 'Measure A',
        summary: 'A synthetic measure.',
        electionDate: new Date('2026-11-03T00:00:00Z'),
      },
    });
    const [, second] = await twice(() => query.getPropositions(0, 10));
    const [cached] = second.items;
    expect(serialize(cached.createdAt)).not.toBeNull();
    expect(serialize(cached.updatedAt)).not.toBeNull();
    // Before #1525 a nullable date came back null from the cache, silently.
    expect(serialize(cached.electionDate)).toBe('2026-11-03T00:00:00.000Z');
  });

  it("propositions: the archived source's fetchedAt, nested", async () => {
    const content = Buffer.from('synthetic measure text', 'utf8');
    const source = await db.sourceVersion.create({
      data: {
        contentHash: createHash('sha256').update(content).digest('hex'),
        content,
        byteSize: content.length,
        sourceUrl: 'https://registrar.example.gov/measure-b.pdf',
        fetchedAt: new Date('2026-10-01T08:00:00Z'),
      },
    });
    const measure = await db.proposition.create({
      data: {
        externalId: 'example-measure-b',
        title: 'Measure B',
        summary: 'A synthetic measure.',
        fullText: 'The full text of a synthetic measure.',
        analysisSummary: 'A synthetic analysis.',
        sourceVersionId: source.id,
      },
      select: { id: true, fullTextHash: true },
    });
    // The analysis read today's text (the database hashes it), so the
    // measure's archived source is named, with when it was fetched.
    await db.proposition.update({
      where: { id: measure.id },
      data: { analysisSourceTextHash: measure.fullTextHash },
    });
    const [, second] = await twice(() => query.getPropositions(0, 10));
    const cached = second.items[0] as unknown as {
      analysisProvenance: { sourceFetchedAt: unknown };
    };
    expect(serialize(cached.analysisProvenance.sourceFetchedAt)).toBe(
      '2026-10-01T08:00:00.000Z',
    );
  });

  it("a county's board: its members' createdAt and updatedAt", async () => {
    await db.jurisdiction.create({
      data: {
        name: 'Example County',
        type: 'COUNTY',
        level: 'COUNTY',
        stateCode: 'CA',
        fipsCode: '06097',
      },
    });
    await db.regionPlugin.create({
      data: {
        name: 'test-example',
        displayName: 'test-example',
        version: '1',
        fipsCode: '06097',
        enabled: true,
      },
    });
    await db.representative.create({
      data: {
        externalId: 'test-example-sup-1',
        regionId: 'test-example',
        name: 'Example Member',
        chamber: 'Board of Supervisors',
        district: '1',
      },
    });
    const [, second] = await twice(() => query.getCountyBoard('06097'));
    const [member] = second.members as unknown as {
      createdAt: unknown;
      updatedAt: unknown;
    }[];
    expect(serialize(member.createdAt)).not.toBeNull();
    expect(serialize(member.updatedAt)).not.toBeNull();
  });

  it('representatives: createdAt and updatedAt', async () => {
    await db.representative.create({
      data: {
        externalId: 'example-supervisor-1',
        name: 'Example Member',
        chamber: 'Board of Supervisors',
        district: '1',
      },
    });
    const [, second] = await twice(() => query.getRepresentatives(0, 10));
    const [cached] = second.items;
    expect(serialize(cached.createdAt)).not.toBeNull();
    expect(serialize(cached.updatedAt)).not.toBeNull();
  });
});
