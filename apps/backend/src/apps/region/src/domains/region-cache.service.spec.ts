import { Test, TestingModule } from '@nestjs/testing';
import { GraphQLISODateTime } from '@nestjs/graphql';
import { MemoryCache } from '@opuspopuli/common';
import {
  decodeCached,
  encodeCached,
  RegionCacheService,
  regionCacheTtlMs,
} from './region-cache.service';
import { REGION_CACHE } from './region.tokens';
import type { ICache } from '@opuspopuli/common';

function createMockCache(): jest.Mocked<ICache<string>> {
  return {
    get: jest.fn(),
    set: jest.fn(),
    has: jest.fn(),
    delete: jest.fn(),
    clear: jest.fn(),
    keys: jest.fn(),
    destroy: jest.fn(),
    size: 0,
  } as unknown as jest.Mocked<ICache<string>>;
}

describe('RegionCacheService', () => {
  let service: RegionCacheService;
  let mockCache: jest.Mocked<ICache<string>>;

  beforeEach(async () => {
    mockCache = createMockCache();
    mockCache.get.mockResolvedValue(undefined);
    mockCache.set.mockResolvedValue(undefined);
    mockCache.delete.mockResolvedValue(true);
    mockCache.keys.mockResolvedValue([]);
    mockCache.destroy.mockResolvedValue(undefined);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RegionCacheService,
        { provide: REGION_CACHE, useValue: mockCache },
      ],
    }).compile();

    service = module.get<RegionCacheService>(RegionCacheService);
  });

  describe('cachedQuery', () => {
    it('returns the cached value on second call without calling queryFn again', async () => {
      const data = { value: 42 };
      mockCache.get.mockResolvedValueOnce(encodeCached(data));

      const queryFn = jest.fn().mockResolvedValue({ value: 99 });
      const result = await service.cachedQuery('test-key', queryFn);

      expect(result).toEqual(data);
      expect(queryFn).not.toHaveBeenCalled();
      expect(mockCache.set).not.toHaveBeenCalled();
    });

    it('calls queryFn on cache miss and caches the result', async () => {
      mockCache.get.mockResolvedValue(undefined);
      const data = { items: ['a', 'b'] };
      const queryFn = jest.fn().mockResolvedValue(data);

      const result = await service.cachedQuery('miss-key', queryFn);

      expect(result).toEqual(data);
      expect(queryFn).toHaveBeenCalledTimes(1);
      expect(mockCache.set).toHaveBeenCalledWith(
        'miss-key',
        encodeCached(data),
      );
    });
  });

  describe('invalidateCache', () => {
    it('deletes only keys with matching prefix', async () => {
      mockCache.keys.mockResolvedValue([
        'propositions:all',
        'propositions:page-1',
        'meetings:all',
      ]);

      await service.invalidateCache('propositions:');

      expect(mockCache.delete).toHaveBeenCalledTimes(2);
      expect(mockCache.delete).toHaveBeenCalledWith('propositions:all');
      expect(mockCache.delete).toHaveBeenCalledWith('propositions:page-1');
      expect(mockCache.delete).not.toHaveBeenCalledWith('meetings:all');
    });

    it('does nothing when no keys match the prefix', async () => {
      mockCache.keys.mockResolvedValue([
        'meetings:all',
        'representatives:0:10',
      ]);

      await service.invalidateCache('propositions:');

      expect(mockCache.delete).not.toHaveBeenCalled();
    });
  });
});

describe('cached dates (#1525)', () => {
  const MEETING = {
    id: 'm1',
    scheduledAt: new Date('2026-12-08T17:00:00.000Z'),
    electionDate: null,
    day: '2028-03-07',
    nested: [{ at: new Date('2026-12-06T10:00:00.000Z') }],
  };

  it('reads back as a Date each value that was one, and nothing else', () => {
    const back = decodeCached<typeof MEETING>(
      encodeCached(MEETING) as string,
    ) as typeof MEETING;
    expect(back).toEqual(MEETING);
    expect(back.scheduledAt).toBeInstanceOf(Date);
    expect(back.nested[0].at).toBeInstanceOf(Date);
    // A calendar day served as a string stays a string.
    expect(back.day).toBe('2028-03-07');
  });

  it('reads back a Date at the top, in a list, and null as null', () => {
    const at = new Date('2026-12-08T17:00:00.000Z');
    expect(decodeCached(encodeCached(at) as string)).toEqual(at);
    expect(decodeCached(encodeCached([at, null]) as string)).toEqual([
      at,
      null,
    ]);
    expect(decodeCached(encodeCached(null) as string)).toBeNull();
  });

  it('writes an invalid date as null, as JSON does', () => {
    expect(
      decodeCached(encodeCached({ at: new Date('nope') }) as string),
    ).toEqual({ at: null });
  });

  it("doesn't store undefined", () => {
    expect(encodeCached(undefined)).toBeUndefined();
  });

  it('treats an entry from before this format, or a broken one, as a miss', () => {
    expect(decodeCached(JSON.stringify(MEETING))).toBeUndefined();
    expect(decodeCached('v2|{not json')).toBeUndefined();
  });

  it('serves a second, cached read whose non-null dates the DateTime scalar accepts', async () => {
    const service = new RegionCacheService(
      new MemoryCache<string>({ ttlMs: 60_000, maxSize: 10 }),
    );
    const query = jest.fn().mockResolvedValue({ items: [MEETING] });
    await service.cachedQuery('meetings:0:10', query);
    const cached = await service.cachedQuery<{ items: (typeof MEETING)[] }>(
      'meetings:0:10',
      query,
    );
    expect(query).toHaveBeenCalledTimes(1);
    expect(GraphQLISODateTime.serialize(cached.items[0].scheduledAt)).toBe(
      '2026-12-08T17:00:00.000Z',
    );
  });

  it('reads afresh, and rewrites, an entry from before this format', async () => {
    const store = new MemoryCache<string>({ ttlMs: 60_000, maxSize: 10 });
    await store.set('meetings:0:10', JSON.stringify({ items: [MEETING] }));
    const service = new RegionCacheService(store);
    const query = jest.fn().mockResolvedValue({ items: [MEETING] });
    const result = await service.cachedQuery<{ items: (typeof MEETING)[] }>(
      'meetings:0:10',
      query,
    );
    expect(query).toHaveBeenCalledTimes(1);
    expect(result.items[0].scheduledAt).toBeInstanceOf(Date);
    expect(await store.get('meetings:0:10')).toMatch(/^v2\|/);
  });
});

describe('regionCacheTtlMs (#1525)', () => {
  const FOUR_HOURS = 4 * 60 * 60 * 1000;

  it('is four hours by default, and off under NODE_ENV=test', () => {
    expect(regionCacheTtlMs({ NODE_ENV: 'production' })).toBe(FOUR_HOURS);
    expect(regionCacheTtlMs({})).toBe(FOUR_HOURS);
    expect(regionCacheTtlMs({ NODE_ENV: 'test' })).toBe(0);
  });

  it('takes REGION_CACHE_TTL_MS over either, so UAT can run with the cache on', () => {
    expect(
      regionCacheTtlMs({ NODE_ENV: 'test', REGION_CACHE_TTL_MS: '300000' }),
    ).toBe(300_000);
    expect(
      regionCacheTtlMs({ NODE_ENV: 'production', REGION_CACHE_TTL_MS: '0' }),
    ).toBe(0);
  });

  it('ignores a value that is not whole milliseconds, and says so', () => {
    const warn = jest.fn();
    expect(
      regionCacheTtlMs({ NODE_ENV: 'test', REGION_CACHE_TTL_MS: '5m' }, warn),
    ).toBe(0);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"5m"'));
  });
});
