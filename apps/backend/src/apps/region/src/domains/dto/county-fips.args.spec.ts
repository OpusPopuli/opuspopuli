import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { CountyFipsArgs } from './county-fips.args';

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
