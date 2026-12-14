import { ArgsType, Field, Float } from '@nestjs/graphql';
import { IsNumber, IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * The arguments of the briefing-summary queries (#849 Phase 2): the counts
 * and labels the user already sees on the page. Shared by the deprecated
 * `myBriefingSummary` and `myBriefingSummaryResult` (#1452), so the two
 * cannot drift.
 *
 * Validators are required, not decorative: the global ValidationPipe runs
 * with `whitelist`, which strips any property without one. The limits only
 * refuse what no real page sends: `firstName` comes from the profile, whose
 * column holds at most 255 characters, so no stored name is refused. Counts are not range-checked here; the resolver clamps
 * them, as it did before these were a class.
 */
@ArgsType()
export class BriefingSummaryArgs {
  @Field()
  @IsString()
  @MaxLength(16)
  language!: string;

  @Field(() => Float)
  @IsNumber()
  billCount!: number;

  @Field(() => Float)
  @IsNumber()
  repCount!: number;

  @Field(() => Float)
  @IsNumber()
  committeeCount!: number;

  @Field(() => Float)
  @IsNumber()
  propositionCount!: number;

  @Field(() => Float)
  @IsNumber()
  urgentBillCount!: number;

  @Field(() => String, { nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  firstName?: string | null;

  @Field(() => String, { nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  topBillTopAxis?: string | null;
}
