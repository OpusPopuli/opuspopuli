import {
  COUNTY_DATA_TYPES,
  DATA_SOURCES_CACHE,
  DataSourcesQueryService,
  cadenceDays,
  dataSourceRows,
  readKey,
  type ReadsLookup,
} from './data-sources-query.service';
import {
  DataSourceMethod,
  DataSourceStatus,
} from './models/data-sources.model';

/**
 * Where a region's data comes from and what we can't read (#1600). The
 * rows a page shows are built from the region's config and the dates we
 * read each source; their status is a fixed vocabulary.
 */
describe('dataSourceRows (#1600)', () => {
  const now = new Date('2026-12-20T12:00:00Z');
  const daysAgo = (days: number) =>
    new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  const legistar = {
    url: 'https://webapi.legistar.com/v1/napa/events',
    dataType: 'meetings',
    sourceType: 'api',
    contentGoal: 'meetings',
    publisher: {
      name: 'Napa County Board of Supervisors (Legistar)',
      url: 'https://napa.legistar.com/Calendar.aspx',
    },
  };
  const blocked = {
    url: 'https://www.napacounty.gov/405/Campaign-Statements',
    dataType: 'campaign_finance',
    contentGoal: 'campaign finance',
    unavailable: { reason: 'browser-check', checkedOn: '2026-12-16' },
  };
  const readsAt =
    (reads: Record<string, { checked?: Date; read?: Date }>): ReadsLookup =>
    (url, dataType) => {
      const r = reads[readKey(url, dataType)];
      return {
        lastCheckedAt: r?.checked ?? null,
        lastReadAt: r?.read ?? null,
      };
    };
  const none = readsAt({});

  it('names the publisher and links its reader page, not the API', () => {
    const [row] = dataSourceRows({ dataSources: [legistar] }, none, now);

    expect(row).toMatchObject({
      dataType: 'meetings',
      publisherName: 'Napa County Board of Supervisors (Legistar)',
      publisherUrl: 'https://napa.legistar.com/Calendar.aspx',
      method: DataSourceMethod.API,
    });
  });

  it('falls back to the host and a link without query, fragment or credentials', () => {
    const [row] = dataSourceRows(
      {
        dataSources: [
          {
            url: 'https://user:secret@example.gov/agendas?token=abc#list',
            dataType: 'meetings',
            contentGoal: 'meetings',
          },
        ],
      },
      none,
      now,
    );

    expect(row.publisherName).toBe('example.gov');
    expect(row.publisherUrl).toBe('https://example.gov/agendas');
    expect(row.method).toBe(DataSourceMethod.WEB_PAGE);
  });

  it('is READ when read successfully in the last week', () => {
    const [row] = dataSourceRows(
      { dataSources: [legistar] },
      readsAt({
        [readKey(legistar.url, 'meetings')]: {
          checked: daysAgo(1),
          read: daysAgo(1),
        },
      }),
      now,
    );

    expect(row.status).toBe(DataSourceStatus.READ);
    expect(row.lastReadAt).toEqual(daysAgo(1));
  });

  it('is NOT_READ_RECENTLY when checked recently but last read longer ago', () => {
    const [row] = dataSourceRows(
      { dataSources: [legistar] },
      readsAt({
        [readKey(legistar.url, 'meetings')]: {
          checked: daysAgo(1),
          read: daysAgo(30),
        },
      }),
      now,
    );

    expect(row).toMatchObject({
      status: DataSourceStatus.NOT_READ_RECENTLY,
      lastCheckedAt: daysAgo(1),
      lastReadAt: daysAgo(30),
    });
  });

  it('is NOT_READ_RECENTLY when never read', () => {
    const [row] = dataSourceRows({ dataSources: [legistar] }, none, now);

    expect(row.status).toBe(DataSourceStatus.NOT_READ_RECENTLY);
  });

  it("judges recency by the source's own schedule", () => {
    const monthly = {
      ...legistar,
      dataType: 'county_statistics',
      syncCadence: '0 4 15 * *',
    };

    const [row] = dataSourceRows(
      { dataSources: [monthly] },
      readsAt({
        [readKey(monthly.url, 'county_statistics')]: { read: daysAgo(40) },
      }),
      now,
    );

    expect(row.status).toBe(DataSourceStatus.READ);
  });

  it('says what is unavailable, where we tried and why', () => {
    const [row] = dataSourceRows({ dataSources: [blocked] }, none, now);

    expect(row).toMatchObject({
      dataType: 'campaign_finance',
      status: DataSourceStatus.UNAVAILABLE,
      reason: 'browser-check',
      checkedOn: '2026-12-16',
      publisherName: 'www.napacounty.gov',
      publisherUrl: 'https://www.napacounty.gov/405/Campaign-Statements',
      lastCheckedAt: null,
      lastReadAt: null,
    });
  });

  it('never passes on a reason outside the fixed list', () => {
    const [row] = dataSourceRows(
      {
        dataSources: [
          {
            ...blocked,
            unavailable: {
              reason: 'the county is blocking us',
              checkedOn: '2026-12-16',
            },
            gaps: [
              { field: 'photos', reason: 'whatever', checkedOn: '2026-12-16' },
            ],
          },
        ],
      },
      none,
      now,
    );

    expect(row.reason).toBe('not-found');
    expect(row.gaps).toEqual([]);
  });

  it('carries the gaps of a readable source', () => {
    const [row] = dataSourceRows(
      {
        dataSources: [
          {
            ...legistar,
            gaps: [
              {
                field: 'upcomingMeetings',
                reason: 'login-required',
                checkedOn: '2026-12-19',
              },
            ],
          },
        ],
      },
      none,
      now,
    );

    expect(row.gaps).toEqual([
      {
        field: 'upcomingMeetings',
        reason: 'login-required',
        checkedOn: '2026-12-19',
      },
    ]);
  });

  it('gives one row for sources of one type from one publisher, with the latest reads', () => {
    const ballot = (id: number) => ({
      url: `https://acvote.example.gov/elections?id=${id}`,
      dataType: 'propositions',
      contentGoal: 'measures',
      publisher: {
        name: 'Alameda County Registrar of Voters',
        url: 'https://acvote.example.gov/elections',
      },
    });

    const rows = dataSourceRows(
      { dataSources: [ballot(259), ballot(260)] },
      readsAt({
        [readKey(ballot(259).url, 'propositions')]: { read: daysAgo(2) },
      }),
      now,
    );

    expect(rows).toHaveLength(1);
    expect(rows[0].lastReadAt).toEqual(daysAgo(2));
  });

  it("keeps one type's rows together, in the order the config first names it", () => {
    const page = (path: string, dataType: string) => ({
      url: `https://${path}.example.gov/`,
      dataType,
      contentGoal: dataType,
    });

    const rows = dataSourceRows(
      {
        dataSources: [
          page('assembly', 'meetings'),
          page('assembly', 'representatives'),
          page('senate', 'meetings'),
        ],
      },
      none,
      now,
    );

    expect(rows.map((r) => [r.dataType, r.publisherName])).toEqual([
      ['meetings', 'assembly.example.gov'],
      ['meetings', 'senate.example.gov'],
      ['representatives', 'assembly.example.gov'],
    ]);
  });

  it("adds a NOT_CONFIGURED row for each expected type the config doesn't have", () => {
    const rows = dataSourceRows(
      { dataSources: [legistar, blocked] },
      none,
      now,
      COUNTY_DATA_TYPES,
    );

    expect(rows.map((r) => [r.dataType, r.status])).toEqual([
      ['meetings', DataSourceStatus.NOT_READ_RECENTLY],
      ['campaign_finance', DataSourceStatus.UNAVAILABLE],
      ['representatives', DataSourceStatus.NOT_CONFIGURED],
      ['propositions', DataSourceStatus.NOT_CONFIGURED],
    ]);
  });

  it('has no field that could carry upstream error text', () => {
    const [row] = dataSourceRows({ dataSources: [legistar] }, none, now);

    expect(Object.keys(row).sort()).toEqual([
      'checkedOn',
      'dataType',
      'gaps',
      'lastCheckedAt',
      'lastReadAt',
      'method',
      'publisherName',
      'publisherUrl',
      'reason',
      'status',
    ]);
  });
});

describe('readKey', () => {
  it('matches a read labelled after # or recorded without its query', () => {
    expect(
      readKey('https://webapi.legistar.com/v1/napa/events#Board', 'meetings'),
    ).toBe(readKey('https://webapi.legistar.com/v1/napa/events', 'meetings'));
    expect(readKey('https://api.census.gov/acs5?get=NAME', 'x')).toBe(
      readKey('https://api.census.gov/acs5', 'x'),
    );
  });
});

describe('cadenceDays', () => {
  it.each([
    [undefined, 1],
    ['0 2 * * *', 1],
    ['0 2 * * 0', 7],
    ['0 4 15 * *', 31],
    ['0 4 15 12 *', 366],
  ])('reads %p as every %p day(s)', (cron, days) => {
    expect(cadenceDays(cron)).toBe(days);
  });
});

describe('DataSourcesQueryService cache (#1600)', () => {
  it('drops every cached answer when it starts, after the configs are re-read', async () => {
    const cache = { invalidateCache: jest.fn().mockResolvedValue(undefined) };
    const service = new DataSourcesQueryService({} as never, cache as never);

    await service.onModuleInit();

    expect(cache.invalidateCache).toHaveBeenCalledWith(DATA_SOURCES_CACHE);
  });
});
