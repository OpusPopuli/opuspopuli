import { Injectable, Logger } from "@nestjs/common";
import {
  IRegionProvider,
  RegionInfo,
  DataType,
  Proposition,
  ElectionDate,
  Meeting,
  Representative,
  MinutesWithActions,
  SyncResult,
} from "@opuspopuli/common";

/**
 * Region Service
 *
 * Orchestrates region data fetching using the injected provider.
 * The provider implementation determines where data comes from (example, California, etc.).
 */
@Injectable()
export class RegionService {
  private readonly logger = new Logger(RegionService.name);

  constructor(private readonly provider: IRegionProvider) {
    const info = provider.getRegionInfo();
    this.logger.log(
      `Initialized Region Service with ${provider.getName()} provider (${info.name})`,
    );
  }

  /**
   * Get region information
   */
  getRegionInfo(): RegionInfo {
    return this.provider.getRegionInfo();
  }

  /**
   * Get provider name
   */
  getProviderName(): string {
    return this.provider.getName();
  }

  /**
   * Get supported data types
   */
  getSupportedDataTypes(): DataType[] {
    return this.provider.getSupportedDataTypes();
  }

  /**
   * Fetch propositions from the provider
   */
  async fetchPropositions(): Promise<Proposition[]> {
    this.logger.log("Fetching propositions from provider");
    const startTime = Date.now();

    const propositions = await this.provider.fetchPropositions();

    const duration = Date.now() - startTime;
    this.logger.log(
      `Fetched ${propositions.length} propositions in ${duration}ms`,
    );

    return propositions;
  }

  /**
   * Fetch meetings from the provider
   */
  async fetchMeetings(): Promise<Meeting[]> {
    this.logger.log("Fetching meetings from provider");
    const startTime = Date.now();

    const meetings = await this.provider.fetchMeetings();

    const duration = Date.now() - startTime;
    this.logger.log(`Fetched ${meetings.length} meetings in ${duration}ms`);

    return meetings;
  }

  /**
   * Fetch representatives from the provider
   */
  async fetchRepresentatives(limit?: number): Promise<Representative[]> {
    this.logger.log(
      "Fetching representatives from provider" +
        (limit ? ` (max ${limit} per source)` : ""),
    );
    const startTime = Date.now();

    const representatives = await this.provider.fetchRepresentatives(limit);

    const duration = Date.now() - startTime;
    this.logger.log(
      `Fetched ${representatives.length} representatives in ${duration}ms`,
    );

    return representatives;
  }

  /**
   * The election calendar (#1496). Empty when the provider has no
   * election_dates sources.
   */
  async fetchElectionDates(pipelineJobId?: string): Promise<ElectionDate[]> {
    if (!this.provider.fetchElectionDates) {
      return [];
    }
    return this.provider.fetchElectionDates(pipelineJobId);
  }

  /**
   * Fetch meeting-minutes / journal documents from `pdf_archive`
   * sources under the `meetings` dataType. Optional — only available
   * on providers that implement the method (declarative plugins
   * with at least one `pdf_archive` source). Returns an empty array
   * when the underlying provider doesn't support it. Issue #665.
   */
  async fetchMeetingMinutes(): Promise<MinutesWithActions[]> {
    if (!this.provider.fetchMeetingMinutes) {
      return [];
    }
    this.logger.log("Fetching meeting minutes from provider");
    const startTime = Date.now();

    const bundles = await this.provider.fetchMeetingMinutes();

    const duration = Date.now() - startTime;
    this.logger.log(
      `Fetched ${bundles.length} meeting-minutes documents in ${duration}ms`,
    );

    return bundles;
  }

  /**
   * Sync all supported data types
   * Returns sync results for each data type
   */
  async syncAll(): Promise<SyncResult[]> {
    this.logger.log("Starting full data sync");
    const results: SyncResult[] = [];
    const supportedTypes = this.getSupportedDataTypes();

    for (const dataType of supportedTypes) {
      try {
        const result = await this.syncDataType(dataType);
        results.push(result);
      } catch (error) {
        this.logger.error(`Failed to sync ${dataType}:`, error);
        results.push({
          regionId: this.provider.getName(),
          dataType,
          itemsProcessed: 0,
          itemsCreated: 0,
          itemsUpdated: 0,
          itemsSkipped: 0,
          errors: [(error as Error).message],
          syncedAt: new Date(),
        });
      }
    }

    this.logger.log(`Sync complete. Processed ${results.length} data types.`);
    return results;
  }

  /**
   * Sync a specific data type
   */
  async syncDataType(dataType: DataType): Promise<SyncResult> {
    this.logger.log(`Syncing ${dataType}`);
    const startTime = Date.now();

    let itemsProcessed = 0;

    switch (dataType) {
      case DataType.PROPOSITIONS:
        const propositions = await this.fetchPropositions();
        itemsProcessed = propositions.length;
        break;

      case DataType.MEETINGS:
        const meetings = await this.fetchMeetings();
        itemsProcessed = meetings.length;
        break;

      case DataType.REPRESENTATIVES:
        const representatives = await this.fetchRepresentatives();
        itemsProcessed = representatives.length;
        break;
    }

    const duration = Date.now() - startTime;
    this.logger.log(
      `Synced ${dataType}: ${itemsProcessed} items in ${duration}ms`,
    );

    // Note: itemsCreated and itemsUpdated would be set by the microservice
    // after comparing with database records
    return {
      regionId: this.provider.getName(),
      dataType,
      itemsProcessed,
      itemsCreated: 0,
      itemsUpdated: 0,
      itemsSkipped: 0,
      errors: [],
      syncedAt: new Date(),
    };
  }

  /**
   * Get service information for health checks
   */
  getServiceInfo() {
    const regionInfo = this.getRegionInfo();
    return {
      provider: this.getProviderName(),
      region: regionInfo.name,
      supportedDataTypes: this.getSupportedDataTypes(),
      timezone: regionInfo.timezone,
    };
  }
}
