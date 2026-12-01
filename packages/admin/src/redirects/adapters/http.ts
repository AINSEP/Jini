import type { AdminRedirect, AdminRedirectHitStats, AdminRedirectImportResult, AdminRedirectsPort } from '../../core/ports/redirects.js';
/** Host owns authentication, addressing, retries and error decoding, as in media's adapter. */
export interface RedirectsTransportPort {
  request<T>(required: { path: string; method: 'GET' | 'POST' | 'PATCH' | 'DELETE'; body?: unknown }, optional?: Record<string, never>): Promise<T>;
  url(required: { path: string }, optional?: Record<string, never>): string;
}
/** Map existing HTTP envelopes to the core API without validating or rewriting operator inputs.
 * @example createHttpRedirectsApi({ transport, basePath: workspacePath + '/redirects' }, {});
 */
export function createHttpRedirectsApi(
  { transport, basePath }: { transport: RedirectsTransportPort; basePath: string },
  _optional: Record<string, never> = {},
): AdminRedirectsPort {
  const base = basePath.replace(/\/$/, '');
  const path = (id: string) => `${base}/${encodeURIComponent(id)}`;
  async function record<T = AdminRedirect>({ method, target, body }: { method: 'GET' | 'POST' | 'PATCH' | 'DELETE'; target: string; body?: unknown }): Promise<T> {
    const response = await transport.request<{ data: T }>({ path: target, method, ...(body === undefined ? {} : { body }) });
    return response.data;
  }
  return {
    async listRedirects(_required, filter = {}) {
      const query = new URLSearchParams();
      for (const key of ['status', 'source', 'matchType'] as const) {
        if (filter[key] !== undefined) query.set(key, filter[key]);
      }
      const suffix = query.size ? `?${query.toString()}` : '';
      return record<readonly AdminRedirect[]>({ method: 'GET', target: `${base}${suffix}` });
    },
    getRedirect: ({ id }) => record({ method: 'GET', target: path(id) }),
    createRedirect: (input, options = {}) => record({ method: 'POST', target: base, body: { ...input, ...options } }),
    updateRedirect: ({ id }, patch = {}) => record({ method: 'PATCH', target: path(id), body: patch }),
    tombstoneRedirect: ({ id }) => record({ method: 'DELETE', target: path(id) }),
    async getRedirectHitStats({ id }) {
      return record<AdminRedirectHitStats>({ method: 'GET', target: `${path(id)}/hits` });
    },
    importRedirects: ({ rules }) => transport.request<AdminRedirectImportResult>({ path: `${base}/import`, method: 'POST', body: { rules } }),
  };
}
