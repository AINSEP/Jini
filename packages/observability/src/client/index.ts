/** @file What the observability page reads, fetched from the module's routes. The host passes `fetch`,
 * so its own sign-in, headers and base address apply. */
import type { TraceClearResult } from '@jini-ai/core/contracts/observability';
import type { ObservabilityBaselineWriter, ObservabilityExportStatus, ObservabilityLosses, ObservabilityPageData, ObservabilityReader } from '@jini-ai/core/contracts/observability-module';
import { READS, type ReadDefinition } from '../routes/read-table.js';

export type ObservabilityReadName = keyof ObservabilityReader;

export type ObservabilityFetch = (
  url: string, init: { readonly method: string; readonly headers: Record<string, string>; readonly body?: string },
) => Promise<Response>;

/** A request that failed, with what a person needs to report it. */
export class ObservabilityRequestError extends Error {
  readonly code: string;
  /** Present when the server recorded the failure under an id. */
  readonly errorId: string | undefined;
  readonly status: number | undefined;

  constructor({ message, code }: { message: string; code: string }, { errorId, status, cause }: {
    errorId?: string | undefined; status?: number | undefined; cause?: unknown;
  } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'ObservabilityRequestError';
    this.code = code;
    this.errorId = errorId;
    this.status = status;
  }
}

function queryString(query: object): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, Array.isArray(value) ? value.join(',') : String(value));
  }
  const text = params.toString();
  return text === '' ? '' : `?${text}`;
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/** The server's own words when it sent them; otherwise what was wrong with the answer. */
function refusalOf({ body, status }: { body: unknown; status: number }): ObservabilityRequestError {
  const error = (body as { error?: { code?: unknown; message?: unknown; requestId?: unknown } } | undefined)?.error;
  return new ObservabilityRequestError({
    code: textOf(error?.code) ?? 'observability_bad_response',
    message: textOf(error?.message) ?? `The server answered ${status} without saying why.`,
  }, { errorId: textOf(error?.requestId), status });
}

/** A GET, or a POST of `body` as JSON. */
async function send({ fetch, url, body }: { fetch: ObservabilityFetch; url: string; body?: object }): Promise<Response> {
  const accept = { accept: 'application/json' };
  try {
    return await fetch(url, body === undefined
      ? { method: 'GET', headers: accept }
      : { method: 'POST', headers: { ...accept, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ObservabilityRequestError({ code: 'observability_request_failed', message: `The request did not reach the server: ${reason}` }, { cause: error });
  }
}

async function readJson({ response }: { response: Response }): Promise<unknown> {
  try {
    return await response.json() as unknown;
  } catch {
    return undefined;
  }
}

/** The body of an answer that went well; anything else is thrown. */
async function answered({ response }: { response: Response }): Promise<object> {
  const body = await readJson({ response });
  if (!response.ok || typeof body !== 'object' || body === null) throw refusalOf({ body, status: response.status });
  return body;
}

function read({ fetch, baseUrl, definition }: {
  fetch: ObservabilityFetch; baseUrl: string; definition: Pick<ReadDefinition, 'path' | 'wrap'>;
}) {
  return async (query: object = {}): Promise<unknown> => {
    const response = await send({ fetch, url: `${baseUrl}${definition.path}${queryString(query)}` });
    const body = await answered({ response });
    return definition.wrap === undefined ? body : unwrap({ body, wrap: definition.wrap, status: response.status });
  };
}

/** What the server mounts only when the app asks for it, so the page is told the same. */
function extras(
  { fetch, baseUrl }: { fetch: ObservabilityFetch; baseUrl: string },
  { clear, exportStatus, losses }: { clear: boolean; exportStatus: boolean; losses: boolean },
): ObservabilityPageData {
  const status = read({ fetch, baseUrl, definition: { path: '/export/status', wrap: 'exporters' } });
  const lost = read({ fetch, baseUrl, definition: { path: '/losses' } });
  return {
    ...(clear ? {
      clearTrace: async () => await answered({ response: await send({ fetch, url: `${baseUrl}/clear`, body: {} }) }) as TraceClearResult,
    } : {}),
    ...(exportStatus ? { readExportStatus: async () => await status() as readonly ObservabilityExportStatus[] } : {}),
    ...(losses ? { readLosses: async () => await lost() as ObservabilityLosses } : {}),
  };
}

/** An answer without its key would read as "not answered yet", and the page would wait for ever. */
function unwrap({ body, wrap, status }: { body: object; wrap: string; status: number }): unknown {
  const value = (body as Record<string, unknown>)[wrap];
  if (value !== undefined && value !== null) return value;
  throw new ObservabilityRequestError(
    { code: 'observability_bad_response', message: `The server answered ${status} without the "${wrap}" key the page reads.` },
    { status },
  );
}

/**
 * The page's `data` over HTTP. `baseUrl` is where the host mounted the routes.
 *
 * `reads` names what the server's reader has: a read left out gets no tab, instead of a tab whose
 * requests all answer 404. Absent offers every read. `clear`, `exportStatus` and `losses` are `true` when the
 * routes were mounted with them.
 */
export function createObservabilityClient(
  { fetch, baseUrl }: { fetch: ObservabilityFetch; baseUrl: string },
  { reads, clear = false, exportStatus = false, losses = false, saveBaseline = false }: {
    saveBaseline?: boolean;
    reads?: readonly ObservabilityReadName[] | undefined; clear?: boolean | undefined; exportStatus?: boolean | undefined;
    losses?: boolean | undefined;
  } = {},
): ObservabilityPageData {
  // Custom record routes exist only when offered by the host. Preserve the default page layout.
  const offered = READS.filter(({ method }) => reads?.includes(method) ?? (method !== 'readRecords' && method !== 'readRecordKinds'));
  const root = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
  const reading = Object.fromEntries(offered.map(definition => [definition.method, read({ fetch, baseUrl: root, definition })]));
  return {
    ...reading as ObservabilityPageData, ...extras({ fetch, baseUrl: root }, { clear, exportStatus, losses }),
    ...(saveBaseline ? { saveVersionBaseline: baselineSaver(fetch, root) } : {}),
  };
}

function baselineSaver(fetch: ObservabilityFetch, root: string): ObservabilityBaselineWriter['saveVersionBaseline'] {
  return async body => await answered({ response: await send({ fetch, url: `${root}/versions/baseline`, body }) }) as { savedAt: number };
}
