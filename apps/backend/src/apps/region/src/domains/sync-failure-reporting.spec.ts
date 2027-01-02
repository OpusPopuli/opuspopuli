import { DataType } from '@opuspopuli/region-provider';
import {
  failedResult,
  notWired,
  SYNCED_DATA_TYPES,
  typesForFailedBuild,
} from './sync-failure-reporting';

describe('sync failure reporting (#1646)', () => {
  const config = {
    regionId: 'example-county',
    dataSources: [
      { dataType: DataType.MEETINGS, url: 'https://a.example.gov' },
      { dataType: DataType.MEETINGS, url: 'https://b.example.gov' },
      { dataType: DataType.CIVICS, url: 'https://c.example.gov' },
      // Only an unavailable source: the plugin would have skipped it (#1600).
      {
        dataType: DataType.CAMPAIGN_FINANCE,
        url: 'https://d.example.gov',
        unavailable: { reason: 'browser-check' },
      },
      { dataType: 'not-a-type', url: 'https://e.example.gov' },
    ],
  };

  describe('typesForFailedBuild', () => {
    it('names each type the config can read, once', () => {
      expect(typesForFailedBuild(config)).toEqual([
        DataType.MEETINGS,
        DataType.CIVICS,
      ]);
    });

    it('limits them to the types requested', () => {
      expect(
        typesForFailedBuild(config, [DataType.MEETINGS, DataType.BILLS]),
      ).toEqual([DataType.MEETINGS]);
    });

    it('names nothing for a requested type the county does not declare', () => {
      expect(typesForFailedBuild(config, [DataType.BILLS])).toEqual([]);
    });

    it('files a county whose every source is unavailable under the types it names', () => {
      const allUnavailable = {
        dataSources: [
          {
            dataType: DataType.CAMPAIGN_FINANCE,
            url: 'https://d.example.gov',
            unavailable: { reason: 'browser-check' },
          },
        ],
      };
      expect(typesForFailedBuild(allUnavailable)).toEqual([
        DataType.CAMPAIGN_FINANCE,
      ]);
    });

    it('never files a failure under a type no sync handles', () => {
      expect(
        typesForFailedBuild(
          { dataSources: [{ dataType: DataType.BOUNDARIES }] },
          [DataType.BOUNDARIES],
        ),
      ).toEqual([]);
      expect(typesForFailedBuild(null)).not.toContain(DataType.BOUNDARIES);
      expect(typesForFailedBuild(null)).not.toContain(DataType.LOBBYING);
    });

    it('leaves out a type with only unavailable sources', () => {
      expect(typesForFailedBuild(config, [DataType.CAMPAIGN_FINANCE])).toEqual(
        [],
      );
    });

    it.each([
      ['no dataSources', { regionId: 'x' }],
      ['dataSources not an array', { dataSources: 'x' }],
      ['null', null],
      ['sources with no readable type', { dataSources: [null, {}] }],
    ])(
      'falls back to the requested types when the config has %s',
      (_label, broken) => {
        expect(
          typesForFailedBuild(broken, [DataType.MEETINGS, DataType.BILLS]),
        ).toEqual([DataType.MEETINGS, DataType.BILLS]);
      },
    );

    it('falls back to every synced type when nothing was requested and none is named', () => {
      expect(typesForFailedBuild(null)).toEqual([...SYNCED_DATA_TYPES]);
    });
  });

  it('notWired names the sync and what is missing', () => {
    expect(notWired('Meetings', 'MeetingsSyncService').message).toBe(
      'Meetings sync is not wired: MeetingsSyncService is not provided',
    );
  });

  it.each([
    [new Error('boom'), 'boom'],
    ['a thrown string', 'a thrown string'],
  ])('failedResult records %p as its message', (thrown, message) => {
    expect(failedResult('example-county', DataType.MEETINGS, thrown)).toEqual(
      expect.objectContaining({
        regionId: 'example-county',
        dataType: DataType.MEETINGS,
        itemsProcessed: 0,
        errors: [message],
      }),
    );
  });
});
