import 'src/common/tracing'; // Must be first — OTel patches modules before they load
import { setGlobalHttpPool, installCrawlerIdentity } from '@opuspopuli/common';
import { runService } from 'src/common/preflight';
import { installStructuredLogger } from 'src/common/logging/logging-config';

// First, before preflight: every line this process writes is redacted (#1510).
installStructuredLogger('region-service');
// Every outbound request names us, so a site can tell who we are (#1601).
installCrawlerIdentity();

// Configure the global undici dispatcher BEFORE any fetch calls fire.
// Default undici headersTimeout is 300_000ms (5 min); civics-extraction
// calls can run up to llmRequestTimeoutMs (currently 1_200_000ms / 20 min
// for the CA Assembly civics source). The undici timeout must exceed the
// highest per-source llmRequestTimeoutMs so the provider's AbortController
// fires first (clean LLMError) rather than undici (opaque TypeError:
// fetch failed). 1_350_000ms = 22.5 min gives 2.5 min headroom. See
// OLLAMA_REQUEST_TIMEOUT_MS in docker-compose-uat.yml and issue #669.
setGlobalHttpPool({
  headersTimeoutMs: 1_350_000,
  bodyTimeoutMs: 1_350_000,
});

runService(() => import('./app.module'), { portEnvVar: 'REGION_PORT' });
