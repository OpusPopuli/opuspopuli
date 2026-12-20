import { gql } from "@apollo/client";

/**
 * Where a region's data comes from, when we last checked and read it, and
 * what we can't read and why (#1600). Public.
 */

export type DataSourceStatus =
  | "READ"
  | "NOT_READ_RECENTLY"
  | "UNAVAILABLE"
  | "NOT_CONFIGURED";

export type DataSourceMethod = "API" | "WEB_PAGE" | "BULK_FILE" | "DOCUMENTS";

/** Something a readable source lacks that a page would show. */
export interface DataSourceGap {
  /** upcomingMeetings, photos, phone, website, districtBoundaries… */
  field: string;
  /** From the fixed list: browser-check, scanned-behind-form, … */
  reason: string;
  /** YYYY-MM-DD. */
  checkedOn: string;
}

/** One publisher's source of one kind of data. */
export interface DataSource {
  dataType: string;
  status: DataSourceStatus;
  publisherName: string | null;
  /** A page a reader can open: never a query string or credentials. */
  publisherUrl: string | null;
  method: DataSourceMethod | null;
  lastCheckedAt: string | null;
  lastReadAt: string | null;
  /** UNAVAILABLE only: why, from the fixed list. */
  reason: string | null;
  /** UNAVAILABLE only: when last confirmed, YYYY-MM-DD. */
  checkedOn: string | null;
  gaps: DataSourceGap[];
}

/** A region's sources: the state's, or an enabled county's. */
export interface RegionDataSources {
  regionId: string;
  regionName: string;
  fips: string | null;
  sources: DataSource[];
}

export interface CountyDataSourcesData {
  /** Null when the county isn't enabled on this node. */
  countyDataSources: RegionDataSources | null;
}

export interface DataSourcesIndexData {
  dataSourcesIndex: RegionDataSources[];
}

const SOURCE_FIELDS = gql`
  fragment DataSourceFields on DataSourceModel {
    dataType
    status
    publisherName
    publisherUrl
    method
    lastCheckedAt
    lastReadAt
    reason
    checkedOn
    gaps {
      field
      reason
      checkedOn
    }
  }
`;

/** An enabled county's sources (#1600). */
export const GET_COUNTY_DATA_SOURCES = gql`
  ${SOURCE_FIELDS}
  query GetCountyDataSources($fips: String!) {
    countyDataSources(fips: $fips) {
      regionId
      regionName
      fips
      sources {
        ...DataSourceFields
      }
    }
  }
`;

/** The state's sources and every enabled county's, the state first. */
export const GET_DATA_SOURCES_INDEX = gql`
  ${SOURCE_FIELDS}
  query GetDataSourcesIndex {
    dataSourcesIndex {
      regionId
      regionName
      fips
      sources {
        ...DataSourceFields
      }
    }
  }
`;

/** A county's sources of one kind of data, in the order the page lists them. */
export function sourcesOf(
  region: RegionDataSources | null | undefined,
  dataType: string,
): DataSource[] {
  return region?.sources.filter((s) => s.dataType === dataType) ?? [];
}
