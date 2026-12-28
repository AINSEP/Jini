import { afterSettled } from '@jini-ai/core/errors/idioms';
import type { MonitoringSourceMap, MonitoringSourceMapAdapter } from '@jini-ai/core/contracts/observability-module';

const WEB_PATH_SEGMENTS: ReadonlySet<string> = new Set(['.', '..']);

interface SentrySourceMapOptions {
  readonly origin: string;
  readonly organization: string;
  readonly project: string;
  readonly resolveToken: () => Promise<string | undefined>;
  readonly fetch: typeof globalThis.fetch;
}

function projectPath({ origin, organization, project }: SentrySourceMapOptions): string {
  const url = new URL(origin);
  if (url.origin + '/' !== url.href || url.protocol !== 'https:') {
    throw new TypeError('The source map service requires an HTTPS origin.');
  }
  const slug = /^[a-z0-9_-]{1,200}$/i;
  if (!slug.test(organization) || !slug.test(project)) {
    throw new TypeError('Source map uploads require valid organization and project identifiers.');
  }
  return `${url.origin}/api/0/projects/${organization}/${project}/releases`;
}

function uploadRequest({ release, asset, content }: MonitoringSourceMap): { version: string; body: FormData } {
  // URL normalizes literal dot segments, even when the caller supplies an encoded spelling.
  if (!release || WEB_PATH_SEGMENTS.has(release) || release.length > 200 || /[\/\\\r\n\0]/.test(release)) {
    throw new TypeError('Invalid source map release.');
  }
  if (asset.length === 0 || asset.length > 2048 || /[\r\n\0]/.test(asset)) throw new TypeError('Invalid source map asset name.');
  if (content.byteLength === 0 || content.byteLength > 32 * 1024 * 1024) throw new TypeError('Invalid source map size.');
  const body = new FormData();
  body.set('name', asset);
  body.set('file', new Blob([new Uint8Array(content)], { type: 'application/json' }), 'source.map');
  return { version: encodeURIComponent(release), body };
}

/** Upload an explicitly selected map to an existing release in the configured Sentry project. */
export function createSentrySourceMapAdapter(required: SentrySourceMapOptions, _optional: Record<string, never> = {}): MonitoringSourceMapAdapter {
  const base = projectPath(required);
  return {
    async upload({ sourceMap }) {
      const { version, body } = uploadRequest(sourceMap);
      let response: Response;
      try {
        const token = await required.resolveToken();
        // Construct the request only after the host provides its current scoped credential.
        if (!token) throw new Error('The source map upload credential is unavailable.');
        response = await required.fetch(`${base}/${version}/files/`, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000), body,
          headers: { authorization: `Bearer ${token}` },
        });
      } catch (error) {
        // Provider or transport errors may quote credentials, filenames or file content.
        const cause = error instanceof DOMException && error.name === 'TimeoutError' ? 'TIMEOUT' : 'UPLOAD_UNAVAILABLE';
        throw new Error('The source map upload could not be sent.', { cause });
      }
      // Headers settle the request. Stream cleanup cannot change the upload outcome.
      if (response.body) await afterSettled({ promise: response.body.cancel() });
      if (!response.ok) throw new Error(`The source map upload returned status ${response.status}.`);
    },
  };
}
