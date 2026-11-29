import 'src/common/tracing'; // Must be first — OTel patches modules before they load
import { runService } from 'src/common/preflight';
import { installStructuredLogger } from 'src/common/logging/logging-config';

// First, before preflight: every line this process writes is redacted (#1510).
installStructuredLogger('documents-service');

runService(() => import('./app.module'), { portEnvVar: 'DOCUMENTS_PORT' });
