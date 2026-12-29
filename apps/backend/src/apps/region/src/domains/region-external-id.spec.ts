import {
  qualifyExternalId,
  requireSyncRegion,
  withRegionQualifiedIds,
} from './region-external-id';

describe('qualifyExternalId (#1641)', () => {
  it('puts the region in front of an id that lacks it', () => {
    expect(qualifyExternalId('california-napa', 'supervisor-1')).toBe(
      'california-napa-supervisor-1',
    );
  });

  it('is idempotent', () => {
    const once = qualifyExternalId('california', 'assembly-22');

    expect(qualifyExternalId('california', once)).toBe(once);
  });

  // A county's id starts with its state's name; qualifying it for the state
  // must not be mistaken for "already qualified" by some looser test.
  it('needs the whole region and its hyphen, not a shared prefix', () => {
    expect(qualifyExternalId('california', 'californiaville-1')).toBe(
      'california-californiaville-1',
    );
  });
});

describe('withRegionQualifiedIds (#1641)', () => {
  it('returns copies, leaving the provider output untouched', () => {
    const items = [{ externalId: 'a-1', name: 'A' }];

    const qualified = withRegionQualifiedIds('california', items);

    expect(qualified).toEqual([{ externalId: 'california-a-1', name: 'A' }]);
    expect(items[0].externalId).toBe('a-1');
  });
});

describe('requireSyncRegion', () => {
  it('returns a named region', () => {
    expect(requireSyncRegion('california-sonoma', 'meetings')).toBe(
      'california-sonoma',
    );
  });

  // An unqualified id matches no stored row, so a sync without a region
  // would insert every record again (#1641).
  it.each([undefined, '', 'unknown'])(
    'throws for a region that cannot be named (%p)',
    (regionId) => {
      expect(() => requireSyncRegion(regionId, 'representatives')).toThrow(
        /Refusing to sync representatives with no region/,
      );
    },
  );
});
