import { gql } from "@apollo/client";

// ============================================
// Types
// ============================================

/** The adjacent county needing the fewest signatures. */
export interface CheapestNeighbor {
  fips: string;
  name: string;
  signaturesRequired: number;
}

/**
 * One county's signature threshold for a county initiative.
 *
 * Public records only. Nothing on this route may carry user, signup or
 * activation data (#1105 criterion 9) — the landing page works without a
 * session, and a field that needed one would either leak or break it.
 */
export interface CountyThreshold {
  fips: string;
  name: string;
  gubernatorialVotes: number;
  gubernatorialYear: number;
  registeredVoters: number | null;
  population: number | null;
  /** The population's own record, apart from the votes in sourceUrl (#1476). */
  populationSource: string | null;
  /** The date the population describes; null when its source states none. */
  populationAsOf: string | null;
  /** The region's share of the votes, rounded by its rule, derived server-side. */
  signaturesRequired: number;
  /** signaturesRequired / registeredVoters, or null when registration is unknown. */
  shareOfRegistered: number | null;
  /** 1 = fewest signatures required. */
  rank: number;
  cheapestNeighbor: CheapestNeighbor | null;
  /** The record the figures derive from. Rendered, not decoration. */
  sourceUrl: string;
  retrievedAt: string;
  /**
   * The law that sets the requirement, with its share, as the region's
   * configuration declares it (#1113, #1559).
   */
  legalBasis?: InitiativeLaw | null;
}

/** What an initiative rule's share is of (#1559), as the API names it. */
export type InitiativeDenominator =
  | "GOVERNOR_VOTES"
  | "REGISTERED_VOTERS"
  | "VOTES_CAST";

/** A county initiative's law, as the region declares it (#1559). */
export interface InitiativeLaw {
  citation: string;
  url: string;
  /** e.g. 0.1 for 10%. */
  share?: number | null;
  /** The stronger tier that compels a special election, where there is one. */
  specialElectionShare?: number | null;
  denominator?: InitiativeDenominator | null;
}

/** The state's own initiative requirements, under its region's rule (#1559). */
export interface StatewideInitiative {
  statuteSignatures: number;
  amendmentSignatures: number;
  statuteShare: number;
  amendmentShare: number;
  denominator: InitiativeDenominator;
  votes: number;
  year: number;
  citation: string;
  url: string;
  sourceUrl: string;
  retrievedAt: string;
}

export interface StatewideInitiativeData {
  statewideInitiative: StatewideInitiative | null;
}

export interface CountyThresholdsData {
  countyThresholds: CountyThreshold[];
}

// ============================================
// Documents
// ============================================

/**
 * Every county's threshold, cheapest first.
 *
 * Unauthenticated — this backs the public landing route.
 *
 * Geometry is deliberately absent: it is identical for every visitor and
 * changes at most once a decade, so it ships as a static asset rather than
 * riding on each request. Only the figures come from the API.
 */
export const GET_COUNTY_THRESHOLDS = gql`
  query GetCountyThresholds {
    countyThresholds {
      fips
      name
      gubernatorialVotes
      gubernatorialYear
      registeredVoters
      population
      populationSource
      populationAsOf
      signaturesRequired
      shareOfRegistered
      rank
      cheapestNeighbor {
        fips
        name
        signaturesRequired
      }
      sourceUrl
      retrievedAt
      legalBasis {
        citation
        url
        share
        specialElectionShare
        denominator
      }
    }
  }
`;

/** The fields of the state's requirements a page shows (#1559). */
export const STATEWIDE_INITIATIVE_FIELDS = `
  statuteSignatures
  amendmentSignatures
  statuteShare
  amendmentShare
  denominator
  votes
  year
  citation
  url
  sourceUrl
  retrievedAt
`;

/** The state's own initiative requirements. Unauthenticated, public records. */
export const GET_STATEWIDE_INITIATIVE = gql`
  query GetStatewideInitiative {
    statewideInitiative {
      ${STATEWIDE_INITIATIVE_FIELDS}
    }
  }
`;

// ============================================
// One county (#1477)
// ============================================

/** A board member, with what a reader needs to reach them. */
export interface CountyBoardMember {
  id: string;
  name: string;
  district: string;
  party?: string | null;
  photoUrl?: string | null;
  contactInfo?: {
    email?: string | null;
    website?: string | null;
    offices?: Array<{ name: string; phone?: string | null }> | null;
  } | null;
}

export interface CountyBoard {
  fips: string;
  /** False: the board isn't in the record yet. Not the same as no members. */
  loaded: boolean;
  seatCount: number;
  members: CountyBoardMember[];
  districtLinesLoaded: boolean;
}

/**
 * How to give public comment at a meeting, word for word from its agenda
 * (#1495). Paragraphs are separated by newlines.
 */
export interface MeetingPublicComment {
  text: string;
  /** The agenda it was read from. */
  sourceUrl: string;
  retrievedAt: string;
  /** The agenda's language (BCP 47), to mark the passage with. */
  language: string | null;
}

export interface CountyMeeting {
  id: string;
  title: string;
  body: string;
  scheduledAt: string;
  location?: string | null;
  agendaUrl?: string | null;
  /** Null when the agenda hasn't been read or doesn't say. */
  publicComment?: MeetingPublicComment | null;
}

export interface CountyViewData {
  countyBoard: CountyBoard;
}

export interface NextMeetingData {
  upcomingMeetings: CountyMeeting[];
}

/**
 * One county's board and its next meeting, by the county's own code
 * (#1481, #1482). Public: a county code chosen from a list isn't personal.
 */
export const GET_COUNTY_VIEW = gql`
  query GetCountyView($fips: String!) {
    countyBoard(fips: $fips) {
      fips
      loaded
      seatCount
      districtLinesLoaded
      members {
        id
        name
        district
        party
        photoUrl
        contactInfo {
          email
          website
          offices {
            name
            phone
          }
        }
      }
    }
  }
`;

/**
 * A county's next meeting, with how to comment at it (#1482, #1495). Its own
 * query so it can always be read from the network: "next" moves with the
 * date, and the instructions (a webinar link, an ID) change with each
 * meeting, so a cached answer could show a past meeting's.
 */
export const GET_NEXT_MEETING = gql`
  query GetNextMeeting($fips: String!) {
    upcomingMeetings(fips: $fips, take: 1) {
      id
      title
      body
      scheduledAt
      location
      agendaUrl
      publicComment {
        text
        sourceUrl
        retrievedAt
        language
      }
    }
  }
`;

// ============================================
// A county's figures (#1485, #1490)
// ============================================

/** One sourced figure: its latest vintage, and the state's of the same. */
export interface CountyStatistic {
  metric: string;
  value: number;
  /** Where the source states one (ACS). */
  marginOfError: number | null;
  /** usd, percent, people, years or count. */
  unit: string;
  /** What the figure describes, as its source labels it. */
  vintage: string;
  /** When that vintage ends or was published, YYYY-MM-DD. */
  asOf: string;
  /** The state's value of the same figure and vintage, where given. */
  stateValue: number | null;
  sourceName: string;
  sourceUrl: string;
  retrievedAt: string;
}

export interface CountyStatisticsData {
  countyStatistics: CountyStatistic[];
}

/** A county's figures for "Know your county" (#1490). Public. */
export const GET_COUNTY_STATISTICS = gql`
  query GetCountyStatistics($fips: String!) {
    countyStatistics(fips: $fips) {
      metric
      value
      marginOfError
      unit
      vintage
      asOf
      stateValue
      sourceName
      sourceUrl
      retrievedAt
    }
  }
`;

// ============================================
// A county's civic activity (#1482, #1483, #1490)
// ============================================

/** How many meetings a county has held since a date, and its record's source. */
export interface CountyMeetingsCount {
  count: number;
  /** Null when the region has no one meetings source: the figure isn't shown. */
  sourceUrl: string | null;
  retrievedAt: string;
}

/** A measure on one of a county's ballots. */
export interface CountyMeasure {
  id: string;
  title: string;
}

/** One of a county's ballots and the measures on it. */
export interface CountyBallot {
  electionDate: string;
  measures: CountyMeasure[];
}

export interface CountyActivityData {
  /** Null when the county's meetings aren't in the record for the period. */
  meetingsCount: CountyMeetingsCount | null;
  countyMeasures: {
    /** False when the county's measures aren't in the record. */
    loaded: boolean;
    elections: CountyBallot[];
  };
}

/**
 * A county's civic activity for "Know your county" (#1490): the meetings it
 * has held since a date, and the measures on its recent ballots.
 * Public.
 */
export const GET_COUNTY_ACTIVITY = gql`
  query GetCountyActivity($fips: String!, $since: DateTime!) {
    meetingsCount(fips: $fips, since: $since) {
      count
      sourceUrl
      retrievedAt
    }
    # Three, so that two held ballots remain when the next is already on file.
    countyMeasures(fips: $fips, elections: 3) {
      loaded
      elections {
        electionDate
        measures {
          id
          title
        }
      }
    }
  }
`;

// ============================================
// The next election (#1497, #1490)
// ============================================

/** A county measure on the next ballot. */
export interface NextElectionMeasure {
  id: string;
  title: string;
}

/** The next election a county's voters face, with its stated deadlines. */
export interface NextElection {
  fips: string;
  /** Election day, YYYY-MM-DD. */
  date: string;
  kind: string;
  name: string;
  /** The county's own special election, not a statewide one. */
  countySpecial: boolean;
  /** YYYY-MM-DD, where the source states it. */
  registrationDeadline: string | null;
  vbmRequestDeadline: string | null;
  sourceUrl: string;
  retrievedAt: string;
  /** False: the county's measures aren't in the record, not that it has none. */
  measuresLoaded: boolean;
  measures: NextElectionMeasure[];
}

export interface NextElectionData {
  nextElection: NextElection | null;
}

/** The next election for a county, for its Act band (#1490). Public. */
export const GET_NEXT_ELECTION = gql`
  query GetNextElection($fips: String!) {
    nextElection(fips: $fips) {
      fips
      date
      kind
      name
      countySpecial
      registrationDeadline
      vbmRequestDeadline
      sourceUrl
      retrievedAt
      measuresLoaded
      measures {
        id
        title
      }
    }
  }
`;

// ============================================
// The state's legislature (#1553)
// ============================================

/** One chamber's district map, as drawn, with its source. */
export interface LegislativeChamber {
  type: "STATE_ASSEMBLY_DISTRICT" | "STATE_SENATE_DISTRICT";
  districts: number;
  sourceName: string;
  sourceUrl: string;
  retrievedAt: string;
}

export interface StateLegislatureData {
  stateLegislature: { fips: string; chambers: LegislativeChamber[] };
}

/** How many districts each chamber of the county's state has. Public. */
export const GET_STATE_LEGISLATURE = gql`
  query GetStateLegislature($fips: String!) {
    stateLegislature(fips: $fips) {
      fips
      chambers {
        type
        districts
        sourceName
        sourceUrl
        retrievedAt
      }
    }
  }
`;

// ============================================
// One figure for every county, for the statewide map (#1576)
// ============================================

/** One county's value of a figure. */
export interface CountyStatisticValue {
  fips: string;
  value: number;
  marginOfError: number | null;
}

/** One figure for every county that has it, at a single vintage. */
export interface CountyStatisticLayer {
  metric: string;
  /** usd, percent, people, years or count. */
  unit: string;
  vintage: string;
  asOf: string;
  stateValue: number | null;
  sourceName: string;
  sourceUrl: string;
  retrievedAt: string;
  counties: CountyStatisticValue[];
}

export interface CountyStatisticLayerData {
  countyStatisticLayer: CountyStatisticLayer | null;
}

/** One figure for every county (#1576). Public. */
export const GET_COUNTY_STATISTIC_LAYER = gql`
  query GetCountyStatisticLayer($metric: String!) {
    countyStatisticLayer(metric: $metric) {
      metric
      unit
      vintage
      asOf
      stateValue
      sourceName
      sourceUrl
      retrievedAt
      counties {
        fips
        value
        marginOfError
      }
    }
  }
`;
