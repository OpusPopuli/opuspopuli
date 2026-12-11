import { Module } from '@nestjs/common';
import { StorageModule } from '@opuspopuli/storage-provider';

// RelationalDbModule is global, no need to import

import { ProfileService } from './profile.service';
import { ProfileResolver } from './profile.resolver';
import { GeocodingService } from 'src/common/geocoding/geocoding.service';
import { JurisdictionResolutionService } from './jurisdiction-resolution.service';
import { BoundaryLinkService } from './boundary-link.service';

@Module({
  imports: [StorageModule],
  providers: [
    ProfileService,
    ProfileResolver,
    GeocodingService,
    JurisdictionResolutionService,
    BoundaryLinkService,
  ],
  exports: [ProfileService],
})
export class ProfileModule {}
