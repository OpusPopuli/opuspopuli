import type { DbService } from '@opuspopuli/relationaldb-provider';
import { Prisma } from '@opuspopuli/relationaldb-provider';
import {
  discoverRegionConfigs,
  getRegionsDir,
} from '@opuspopuli/region-provider';
import { ConfigValidator } from '@opuspopuli/scraping-pipeline';

/**
 * Load a state region's own config, as the package ships it and the region
 * service loads it at boot, enabled. Its initiative rules are what the
 * county and statewide figures are computed under (#1559), so a test of
 * those figures reads the real ones rather than a copy of them.
 *
 * `REGION_CONFIGS_DIR` points it at a local checkout, as the service itself.
 */
export async function loadStateRegion(
  db: DbService,
  stateFips: string,
): Promise<void> {
  const { configs } = await discoverRegionConfigs(
    process.env.REGION_CONFIGS_DIR ?? getRegionsDir(),
    { validate: ConfigValidator.validate },
  );
  const state = configs.find((c) => c.config.fipsCode === stateFips);
  if (!state) throw new Error(`no region config with fipsCode ${stateFips}`);
  const data = {
    displayName: state.displayName,
    version: state.version,
    enabled: true,
    fipsCode: stateFips,
    config: state.config as unknown as Prisma.InputJsonValue,
  };
  await db.regionPlugin.upsert({
    where: { name: state.name },
    create: { name: state.name, ...data },
    update: data,
  });
}
