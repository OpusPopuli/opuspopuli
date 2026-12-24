import 'src/common/tracing'; // Must be first — OTel patches modules before they load
import { runService } from 'src/common/preflight';
import { installStructuredLogger } from 'src/common/logging/logging-config';
import { installCrawlerIdentity } from '@opuspopuli/common';

// First, before preflight: every line this process writes is redacted (#1510).
installStructuredLogger('knowledge-service');
// Every outbound request names us, so a site can tell who we are (#1601).
installCrawlerIdentity();

runService(() => import('./app.module'), { portEnvVar: 'KNOWLEDGE_PORT' });
