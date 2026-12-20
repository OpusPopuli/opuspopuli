import { Field, ObjectType, registerEnumType } from '@nestjs/graphql';

/**
 * Where a region's data comes from, when we last read it, and what we
 * can't read (#1600). Every value a page shows is from a fixed vocabulary
 * or the region's public config: no upstream error text has a field here.
 */
export enum DataSourceStatus {
  /** Read successfully in the last week. */
  READ = 'READ',
  /** Not read successfully in the last week, or never. */
  NOT_READ_RECENTLY = 'NOT_READ_RECENTLY',
  /** Declared unavailable in the region's config: syncs don't try it. */
  UNAVAILABLE = 'UNAVAILABLE',
  /** A data type the platform shows for this kind of region, with no source. */
  NOT_CONFIGURED = 'NOT_CONFIGURED',
}

registerEnumType(DataSourceStatus, {
  name: 'DataSourceStatus',
  description:
    'READ: read successfully in the last week. NOT_READ_RECENTLY: not read successfully in the last week. UNAVAILABLE: declared unreadable, with a reason. NOT_CONFIGURED: no source yet.',
});

/** How a source is read, in reader terms. */
export enum DataSourceMethod {
  API = 'API',
  WEB_PAGE = 'WEB_PAGE',
  BULK_FILE = 'BULK_FILE',
  DOCUMENTS = 'DOCUMENTS',
}

registerEnumType(DataSourceMethod, {
  name: 'DataSourceMethod',
  description:
    "API: the publisher's data interface. WEB_PAGE: a page read as published. BULK_FILE: a downloaded export. DOCUMENTS: published documents (PDFs).",
});

@ObjectType({
  description: 'Something a readable source lacks that a page would show.',
})
export class DataSourceGapModel {
  @Field(() => String, {
    description: 'What is missing, as a key (e.g. upcomingMeetings, photos).',
  })
  field!: string;

  @Field(() => String, {
    description:
      'Why, from the fixed list: browser-check, scanned-behind-form, no-dates, login-required, not-found.',
  })
  reason!: string;

  @Field(() => String, { description: 'When last confirmed, YYYY-MM-DD.' })
  checkedOn!: string;
}

@ObjectType({
  description:
    "One publisher's source of one kind of data, with when we last checked and last read it.",
})
export class DataSourceModel {
  @Field(() => String, {
    description: 'meetings, representatives, propositions, campaign_finance…',
  })
  dataType!: string;

  @Field(() => DataSourceStatus)
  status!: DataSourceStatus;

  @Field(() => String, {
    nullable: true,
    description: 'Who publishes it. Null when no source is configured.',
  })
  publisherName?: string | null;

  @Field(() => String, {
    nullable: true,
    description:
      "The publisher's page a reader can open: never a query string or credentials.",
  })
  publisherUrl?: string | null;

  @Field(() => DataSourceMethod, { nullable: true })
  method?: DataSourceMethod | null;

  @Field(() => Date, {
    nullable: true,
    description: 'When we last tried to read it, successfully or not.',
  })
  lastCheckedAt?: Date | null;

  @Field(() => Date, {
    nullable: true,
    description: 'When we last read it successfully.',
  })
  lastReadAt?: Date | null;

  @Field(() => String, {
    nullable: true,
    description:
      'Why it is unavailable, from the fixed list (UNAVAILABLE only).',
  })
  reason?: string | null;

  @Field(() => String, {
    nullable: true,
    description:
      'When it was last confirmed unavailable, YYYY-MM-DD (UNAVAILABLE only).',
  })
  checkedOn?: string | null;

  @Field(() => [DataSourceGapModel])
  gaps!: DataSourceGapModel[];
}

@ObjectType({
  description: "A region's data sources: the state's, or an enabled county's.",
})
export class RegionDataSourcesModel {
  @Field(() => String)
  regionId!: string;

  @Field(() => String)
  regionName!: string;

  @Field(() => String, {
    nullable: true,
    description:
      'The region FIPS code: two digits for a state, five for a county.',
  })
  fips?: string | null;

  @Field(() => [DataSourceModel])
  sources!: DataSourceModel[];
}
