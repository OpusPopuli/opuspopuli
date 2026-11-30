import { ArgsType, Field } from '@nestjs/graphql';
import { Matches } from 'class-validator';

/**
 * A county named by its FIPS code: two state digits, three county digits.
 * Anything else is refused before it reaches a query.
 */
@ArgsType()
export class CountyFipsArgs {
  @Field(() => String, { description: 'County FIPS code, e.g. "06097".' })
  @Matches(/^\d{5}$/, { message: 'fips must be a five-digit county FIPS code' })
  fips!: string;
}
