import {
  Field,
  Float,
  Int,
  ObjectType,
  registerEnumType,
} from '@nestjs/graphql';

/** What an initiative rule's share is of (#1559). */
export enum InitiativeDenominatorGQL {
  /** The votes cast for Governor at the last gubernatorial general. */
  GOVERNOR_VOTES = 'governor_votes',
  REGISTERED_VOTERS = 'registered_voters',
  /** All votes cast at the last general election. */
  VOTES_CAST = 'votes_cast',
}

registerEnumType(InitiativeDenominatorGQL, {
  name: 'InitiativeDenominator',
  description: "What an initiative rule's share is of.",
});

/**
 * The cheapest county adjacent to this one, by signatures required.
 *
 * Adjacency comes from `county_adjacency`, materialized from the loaded
 * county geometry rather than a published adjacency list, so it cannot
 * disagree with the polygons the map draws.
 */
@ObjectType({
  description:
    'The adjacent county with the lowest signature requirement. Null for a county that touches no other.',
})
export class CheapestNeighborModel {
  @Field(() => String, { description: 'County FIPS code.' })
  fips!: string;

  @Field(() => String, { description: 'County display name.' })
  name!: string;

  @Field(() => Int, {
    description:
      "Signatures required in that neighbour, under its region's rule.",
  })
  signaturesRequired!: number;
}

/** A law as a reader sees it cited, with its official text (#1113). */
@ObjectType({
  description:
    'The law a figure is computed under, as the region configuration declares it.',
})
export class LegalBasisModel {
  @Field(() => String, {
    description: 'The citation as a reader sees it, as the region writes it.',
  })
  citation!: string;

  @Field(() => String, { description: 'The official text of the law.' })
  url!: string;

  @Field(() => Float, {
    nullable: true,
    description:
      'The share of the vote total a petition needs under it, e.g. 0.1 (#1559). Set wherever the law sets the requirement.',
  })
  share?: number | null;

  @Field(() => Float, {
    nullable: true,
    description:
      'The stronger tier, where the law has one: the share that compels a special election. Null where it has none.',
  })
  specialElectionShare?: number | null;

  @Field(() => InitiativeDenominatorGQL, {
    nullable: true,
    description: 'What the share is of.',
  })
  denominator?: InitiativeDenominatorGQL | null;
}

/**
 * The state's own initiative requirement (#1559): the signatures an
 * initiative statute and a constitutional amendment need statewide, under
 * the rule the region declares, from the same vote totals as the counties'.
 */
@ObjectType({
  description:
    "The state's initiative requirements, under the rule its region declares.",
})
export class StatewideInitiativeModel {
  @Field(() => Int, {
    description: 'Signatures an initiative statute needs statewide.',
  })
  statuteSignatures!: number;

  @Field(() => Int, {
    description: 'Signatures a constitutional amendment needs statewide.',
  })
  amendmentSignatures!: number;

  @Field(() => Float, { description: 'The share a statute needs, e.g. 0.05.' })
  statuteShare!: number;

  @Field(() => Float, {
    description: 'The share an amendment needs, e.g. 0.08.',
  })
  amendmentShare!: number;

  @Field(() => InitiativeDenominatorGQL, {
    description: 'What the shares are of.',
  })
  denominator!: InitiativeDenominatorGQL;

  @Field(() => Int, {
    description:
      "The vote total the shares are of: the counties' totals, summed.",
  })
  votes!: number;

  @Field(() => Int, { description: 'The election year the votes describe.' })
  year!: number;

  @Field(() => String, {
    description: 'The citation, as the region writes it.',
  })
  citation!: string;

  @Field(() => String, { description: 'The official text of the law.' })
  url!: string;

  @Field(() => String, { description: 'The record the votes come from.' })
  sourceUrl!: string;

  @Field(() => Date, { description: 'When that record was last read.' })
  retrievedAt!: Date;
}

/**
 * One county's signature threshold for a county initiative, under the rule
 * its region declares (#1559): a share of a vote total, with the law that
 * sets it.
 *
 * Public records only. This type must never gain a field that joins to user,
 * signup or activation data (epic #1105, criterion 9): the whole point of the
 * landing page is that it needs no session, so a field requiring one would
 * either leak or break it.
 *
 * Geometry is deliberately absent: the map's shapes are published as static
 * files by the region worker (#1475, #1498).
 */
@ObjectType({
  description:
    "A county's signature threshold for a county initiative, under its region's rule, with the public records it derives from.",
})
export class CountyThresholdModel {
  @Field(() => String, { description: 'County FIPS code.' })
  fips!: string;

  @Field(() => String, { description: 'County display name.' })
  name!: string;

  @Field(() => Int, {
    description:
      "The vote total the region's rule is a share of (legalBasis.denominator). Named for the denominator most regions use: the votes for ALL candidates for Governor at the last gubernatorial general, not the winner's total.",
  })
  gubernatorialVotes!: number;

  @Field(() => Int, {
    description: 'Election year the vote total describes.',
  })
  gubernatorialYear!: number;

  @Field(() => Int, {
    nullable: true,
    description:
      'Registered voters, for context. Never the basis of the requirement here.',
  })
  registeredVoters?: number | null;

  @Field(() => Int, { nullable: true, description: 'County population.' })
  population?: number | null;

  @Field(() => String, {
    nullable: true,
    description:
      'The record the population comes from — a different publication from the vote totals in sourceUrl. Null exactly when population is null: a source is never cited for a figure that is not there.',
  })
  populationSource?: string | null;

  @Field(() => Date, {
    nullable: true,
    description:
      'The date the population figure describes, as its source states it. Null when the source states none.',
  })
  populationAsOf?: Date | null;

  @Field(() => Int, {
    description:
      "gubernatorialVotes times the region's share, rounded as its rule says (up unless it says otherwise: rounding down would understate a legal requirement). Derived per request, never stored, so it cannot drift from the votes it describes.",
  })
  signaturesRequired!: number;

  @Field(() => Float, {
    nullable: true,
    description:
      'signaturesRequired / registeredVoters, as a fraction. Null when registration is unknown. Context only — the legal basis is the vote total.',
  })
  shareOfRegistered?: number | null;

  @Field(() => Int, {
    description:
      'Rank by signaturesRequired, 1 = fewest signatures. Ties share the lower rank.',
  })
  rank!: number;

  @Field(() => CheapestNeighborModel, {
    nullable: true,
    description: 'Adjacent county with the lowest signature requirement.',
  })
  cheapestNeighbor?: CheapestNeighborModel | null;

  @Field(() => String, {
    description:
      'The record this row derives from. Part of the contract, not decoration — a reader must be able to check the figure themselves.',
  })
  sourceUrl!: string;

  @Field(() => Date, { description: 'When the source was last read.' })
  retrievedAt!: Date;

  @Field(() => LegalBasisModel, {
    nullable: true,
    description:
      "The law that sets the requirement, with its share, from the region's configuration. A county whose region declares no rule is not listed.",
  })
  legalBasis?: LegalBasisModel | null;
}
