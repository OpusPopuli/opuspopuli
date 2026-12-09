import { JurisdictionLevelGQL } from './models/jurisdiction.model';
import { jurisdictionLookup, levelOfFips } from './result-jurisdiction';

const STATE = {
  name: 'state-one',
  displayName: 'State One',
  fipsCode: '41',
  enabled: true,
};
const COUNTY = {
  name: 'state-one-county',
  displayName: 'County One',
  fipsCode: '41005',
  enabled: false,
};
const NATION = {
  name: 'federal',
  displayName: 'Federal',
  fipsCode: null,
  enabled: true,
};

describe('levelOfFips', () => {
  it.each([
    ['41', JurisdictionLevelGQL.STATE],
    ['41005', JurisdictionLevelGQL.COUNTY],
    ['4159000', JurisdictionLevelGQL.MUNICIPAL],
    [null, JurisdictionLevelGQL.FEDERAL],
    ['', JurisdictionLevelGQL.FEDERAL],
  ])('reads %p as %s', (fips, level) => {
    expect(levelOfFips(fips)).toBe(level);
  });
});

describe('jurisdictionLookup', () => {
  const lookup = jurisdictionLookup([NATION, COUNTY, STATE]);

  it("names a row's region from its record, at its level", () => {
    expect(lookup('state-one-county')).toEqual({
      level: JurisdictionLevelGQL.COUNTY,
      name: 'County One',
      id: 'state-one-county',
    });
    expect(lookup('state-one')).toEqual({
      level: JurisdictionLevelGQL.STATE,
      name: 'State One',
      id: 'state-one',
    });
  });

  it('gives a row with no region column the enabled state', () => {
    expect(lookup(null)).toEqual({
      level: JurisdictionLevelGQL.STATE,
      name: 'State One',
      id: 'state-one',
    });
  });

  it("keeps a removed region's id as its name rather than invent one", () => {
    expect(lookup('gone')).toEqual({
      level: JurisdictionLevelGQL.STATE,
      name: 'gone',
      id: 'gone',
    });
  });

  it('never takes a disabled state as the legislature', () => {
    const none = jurisdictionLookup([{ ...STATE, enabled: false }]);
    expect(none(null)).toEqual({
      level: JurisdictionLevelGQL.STATE,
      name: '',
      id: null,
    });
  });
});
