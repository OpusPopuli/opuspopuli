import { isProbeRequest } from './tracing-filters';

describe('isProbeRequest (#1512)', () => {
  it.each([
    '/health',
    '/health/live',
    '/health/ready',
    '/health?verbose=1',
    '/metrics',
    '/metrics?name[]=up',
  ])('skips %s', (url) => {
    expect(isProbeRequest({ url })).toBe(true);
  });

  it.each(['/api', '/api/health', '/healthz', '/metrics-export', '/', ''])(
    'traces %s',
    (url) => {
      expect(isProbeRequest({ url })).toBe(false);
    },
  );

  it('traces a request with no url', () => {
    expect(isProbeRequest({})).toBe(false);
  });
});
