import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import {
  CountyFipsArgs,
  MeetingsCountArgs,
  UpcomingMeetingsArgs,
} from './county-fips.args';

const errorsFor = (fips: unknown) =>
  validateSync(plainToInstance(CountyFipsArgs, { fips }));

describe('CountyFipsArgs (#1481)', () => {
  it('accepts a five-digit county code', () => {
    expect(errorsFor('06097')).toHaveLength(0);
  });

  it.each(['6097', '060970', '06O97', 'sup-06097-1', '', ' 06097'])(
    'refuses %p',
    (fips) => {
      expect(errorsFor(fips)).not.toHaveLength(0);
    },
  );
});

describe('UpcomingMeetingsArgs (#1482)', () => {
  const errors = (take: unknown) =>
    validateSync(
      plainToInstance(UpcomingMeetingsArgs, { fips: '06097', take }),
    );

  it.each([1, 3, 20])('accepts take %p', (take) => {
    expect(errors(take)).toHaveLength(0);
  });

  it.each([0, 21, 2.5])('refuses take %p', (take) => {
    expect(errors(take)).not.toHaveLength(0);
  });
});

describe('MeetingsCountArgs (#1482)', () => {
  it('needs a real date', () => {
    const ok = validateSync(
      plainToInstance(MeetingsCountArgs, { fips: '06097', since: new Date() }),
    );
    const bad = validateSync(
      plainToInstance(MeetingsCountArgs, { fips: '06097', since: 'soon' }),
    );
    expect(ok).toHaveLength(0);
    expect(bad).not.toHaveLength(0);
  });
});
