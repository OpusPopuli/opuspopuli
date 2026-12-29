/**
 * A meeting's public-comment instructions (#1495), written by the meetings
 * sync, against a real `postgres_test`: written with the archived agenda,
 * kept when the agenda wasn't read this run, and cleared when the agenda was
 * read and no longer holds them.
 */

import { createHash } from 'node:crypto';
import type { Meeting } from '@opuspopuli/common';
import { DbService } from '@opuspopuli/relationaldb-provider';
import { MeetingsSyncService } from '../../../src/apps/region/src/domains/meetings-sync.service';
import type { UpsertByExternalId } from '../../../src/apps/region/src/domains/propositions-sync.service';
import { cleanDatabase, disconnectDatabase, getDbService } from '../utils';

const PASSAGE =
  'PUBLIC COMMENT: Comment in person, or in writing to clerk@county.example.gov.';

const upsertByExternalId: UpsertByExternalId = async (items, _find, upsert) => {
  await Promise.all(upsert(items));
  return { processed: items.length, created: 0, updated: items.length };
};

describe('meetings public comment (#1495, real DB)', () => {
  let db: DbService;
  let sync: MeetingsSyncService;

  beforeAll(async () => {
    db = await getDbService();
    sync = new MeetingsSyncService(db);
  });

  beforeEach(async () => {
    await cleanDatabase();
  });

  afterAll(async () => {
    await disconnectDatabase();
  });

  async function agenda(): Promise<string> {
    const content = Buffer.from('%PDF-1.7 synthetic agenda', 'utf8');
    const row = await db.sourceVersion.create({
      data: {
        contentHash: createHash('sha256').update(content).digest('hex'),
        content,
        byteSize: content.length,
        sourceUrl: 'https://meetings.example.gov/agenda/1.pdf',
        fetchedAt: new Date('2026-12-06T10:00:00.000Z'),
      },
    });
    return row.id;
  }

  const meeting = (publicComment?: Meeting['publicComment']): Meeting => ({
    externalId: 'example-board-2027-01-05',
    title: 'Board of Supervisors — 2027-01-05',
    body: 'Board of Supervisors',
    scheduledAt: new Date('2027-01-05T17:00:00Z'),
    agendaUrl: 'https://meetings.example.gov/agenda/1.pdf',
    ...(publicComment !== undefined && { publicComment }),
  });

  async function syncWith(item: Meeting) {
    await sync.sync(
      { getName: () => 'example-county', fetchMeetings: async () => [item] },
      undefined,
      upsertByExternalId,
    );
    return db.meeting.findUniqueOrThrow({
      // Stored under the region it was synced for (#1641).
      where: { externalId: 'example-county-example-board-2027-01-05' },
      select: {
        publicComment: true,
        publicCommentRetrievedAt: true,
        publicCommentSourceVersionId: true,
      },
    });
  }

  it('writes the passage, when the agenda was read, and which archived agenda', async () => {
    const sourceVersionId = await agenda();
    const retrievedAt = new Date('2026-12-06T10:00:00.000Z');
    expect(
      await syncWith(meeting({ text: PASSAGE, retrievedAt, sourceVersionId })),
    ).toEqual({
      publicComment: PASSAGE,
      publicCommentRetrievedAt: retrievedAt,
      publicCommentSourceVersionId: sourceVersionId,
    });
  });

  it("keeps the passage when this run didn't read the agenda", async () => {
    const retrievedAt = new Date('2026-12-06T10:00:00.000Z');
    await syncWith(meeting({ text: PASSAGE, retrievedAt }));
    const row = await syncWith(meeting());
    expect(row.publicComment).toBe(PASSAGE);
    expect(row.publicCommentRetrievedAt).toEqual(retrievedAt);
  });

  it('clears the passage when the agenda no longer holds it', async () => {
    await syncWith(
      meeting({
        text: PASSAGE,
        retrievedAt: new Date('2026-12-06T10:00:00.000Z'),
        sourceVersionId: await agenda(),
      }),
    );
    expect(await syncWith(meeting(null))).toEqual({
      publicComment: null,
      publicCommentRetrievedAt: null,
      publicCommentSourceVersionId: null,
    });
  });
});
