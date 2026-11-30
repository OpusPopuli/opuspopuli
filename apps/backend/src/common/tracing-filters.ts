/**
 * Requests not worth a trace (#1512).
 *
 * Docker's healthcheck calls `GET /health` every 10 seconds in every service,
 * and Prometheus scrapes `/metrics` on its own interval. Traced, each made an
 * HTTP span plus one span per middleware layer: most of what Tempo stored,
 * and none of it ever looked at. Probes are answered by the health and
 * metrics endpoints themselves; a trace adds nothing.
 */

/** `/health`, `/health/live`, `/health/ready`, `/metrics` — with or without a query. */
const PROBE_PATH = /^\/(?:health|metrics)(?:[/?]|$)/;

export function isProbeRequest(request: { url?: string }): boolean {
  return PROBE_PATH.test(request.url ?? '');
}
