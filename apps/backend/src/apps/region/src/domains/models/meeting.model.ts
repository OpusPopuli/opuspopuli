import { ObjectType, Field, ID, Int } from '@nestjs/graphql';

/**
 * How to give public comment at a meeting, in its agenda's own words
 * (#1495), with the agenda it came from and when it was read.
 */
@ObjectType({
  description:
    'How to give public comment at a meeting, word for word from its agenda.',
})
export class PublicCommentModel {
  @Field(() => String, {
    description:
      "The agenda's passage, word for word. Paragraphs are separated by newlines.",
  })
  text!: string;

  @Field(() => String, { description: 'The agenda it was read from.' })
  sourceUrl!: string;

  @Field(() => Date, { description: 'When the agenda was read.' })
  retrievedAt!: Date;

  @Field(() => String, {
    nullable: true,
    description:
      "The agenda's language (BCP 47), so a page in another language can mark the passage. Null when the region doesn't name one.",
  })
  language!: string | null;
}

/**
 * Meeting GraphQL model
 */
@ObjectType()
export class MeetingModel {
  @Field(() => ID)
  id!: string;

  @Field()
  externalId!: string;

  @Field()
  title!: string;

  @Field()
  body!: string;

  @Field()
  scheduledAt!: Date;

  @Field({ nullable: true })
  location?: string;

  @Field({ nullable: true })
  agendaUrl?: string;

  @Field({ nullable: true })
  videoUrl?: string;

  @Field(() => PublicCommentModel, {
    nullable: true,
    description:
      "How to give public comment, from the meeting's agenda. Null when the agenda hasn't been read or doesn't say.",
  })
  publicComment?: PublicCommentModel | null;

  @Field()
  createdAt!: Date;

  @Field()
  updatedAt!: Date;
}

/**
 * Paginated meetings response
 */
@ObjectType()
export class PaginatedMeetings {
  @Field(() => [MeetingModel])
  items!: MeetingModel[];

  @Field(() => Int)
  total!: number;

  @Field()
  hasMore!: boolean;
}
