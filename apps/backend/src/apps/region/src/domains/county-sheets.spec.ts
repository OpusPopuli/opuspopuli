/**
 * Matching a state's counties by name (#1488): synthetic state "XS".
 */
import type { DbService } from '@opuspopuli/relationaldb-provider';
import { countyFipsByName } from './county-sheets';

const dbWith = (counties: { name: string; fipsCode: string | null }[]) =>
  ({
    jurisdiction: { findMany: jest.fn().mockResolvedValue(counties) },
  }) as unknown as DbService;

describe('countyFipsByName', () => {
  it('maps each county by its bare, lowercased name', async () => {
    const byName = await countyFipsByName(
      dbWith([
        { name: 'Alder County', fipsCode: '98001' },
        { name: 'Birch  County', fipsCode: '98003' },
        { name: 'Cedar County', fipsCode: null },
      ]),
      'XS',
    );
    expect([...byName]).toEqual([
      ['alder', '98001'],
      ['birch', '98003'],
    ]);
  });

  it('refuses two counties that share a name, rather than keep the last', async () => {
    await expect(
      countyFipsByName(
        dbWith([
          { name: 'Alder County', fipsCode: '98001' },
          { name: 'Alder', fipsCode: '98009' },
        ]),
        'XS',
      ),
    ).rejects.toThrow('Counties 98001 and 98009 in XS share the name "alder"');
  });
});
