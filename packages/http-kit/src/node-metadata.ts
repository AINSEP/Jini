import type { IncomingMessage } from 'node:http';
import type { ServerMethod } from '@jini-ai/core/contracts/server';

const DEFAULT_METHODS: readonly ServerMethod[] = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

export interface RequestMetadataPolicy {
  readonly maxUrlChars?: number;
  readonly rejectDuplicateQuery?: boolean;
  readonly rejectDuplicateHeaders?: boolean;
  /** An allow-list or an injected method decision for the raw path. Defaults to the route table's methods. */
  readonly allowMethod?: readonly string[] | ((required: { method: string; path: string }) => boolean);
}

export type RequestMetadataResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly status: 400 | 414; readonly reason: 'invalid-target' | 'duplicate-query' | 'duplicate-header' | 'url-too-long' }
  | { readonly ok: false; readonly status: 405; readonly reason: 'method-not-allowed'; readonly allow?: readonly string[] };

function repeatedQuery(query: string): boolean {
  const seen = new Set<string>();
  // Compare decoded names so a percent-encoded spelling cannot bypass the uniqueness rule.
  for (const name of new URLSearchParams(query).keys()) {
    if (seen.has(name)) return true;
    seen.add(name);
  }
  return false;
}

function repeatedHeader(rawHeaders: readonly string[]): boolean {
  const seen = new Set<string>();
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const name = rawHeaders[i]?.toLowerCase() ?? '';
    if (seen.has(name)) return true;
    seen.add(name);
  }
  return false;
}

function checkMethod(
  { method, path, allowMethod }: { method: string; path: string; allowMethod: NonNullable<RequestMetadataPolicy['allowMethod']> },
): RequestMetadataResult {
  if (typeof allowMethod === 'function') {
    if (allowMethod({ method, path })) return { ok: true };
    return { ok: false, status: 405, reason: 'method-not-allowed' };
  }
  if (allowMethod.includes(method)) return { ok: true };
  return { ok: false, status: 405, reason: 'method-not-allowed', allow: allowMethod };
}

function invalidTarget({ path, target }: { path: string; target: string }): boolean {
  return !/^\/(?!\/)/.test(path) || path.includes('\\') || target.includes('#');
}

type MetadataFailure = Exclude<RequestMetadataResult, { ok: true }>;

function ambiguousMetadata({ incoming, search }: { incoming: Pick<IncomingMessage, 'rawHeaders'>; search: string },
  { rejectDuplicateQuery = true, rejectDuplicateHeaders = true }: RequestMetadataPolicy,
): MetadataFailure | undefined {
  if (rejectDuplicateQuery && repeatedQuery(search)) return { ok: false, status: 400, reason: 'duplicate-query' };
  if (rejectDuplicateHeaders && repeatedHeader(incoming.rawHeaders)) return { ok: false, status: 400, reason: 'duplicate-header' };
  return undefined;
}

/** Validates the raw target and unfolded header names before routing or constructing a web Request. */
export function validateRequestMetadata(
  incoming: Pick<IncomingMessage, 'url' | 'method' | 'rawHeaders'>,
  policy: RequestMetadataPolicy = {},
): RequestMetadataResult {
  const { maxUrlChars = 4096, allowMethod = DEFAULT_METHODS } = policy;
  const target = incoming.url ?? '';
  if (target.length > maxUrlChars) return { ok: false, status: 414, reason: 'url-too-long' };
  const path = target.split('?', 1)[0] ?? '';
  if (invalidTarget({ path, target })) return { ok: false, status: 400, reason: 'invalid-target' };
  const failure = ambiguousMetadata({ incoming, search: target.slice(path.length) }, policy);
  return failure ?? checkMethod({ method: incoming.method ?? '', path, allowMethod });
}
