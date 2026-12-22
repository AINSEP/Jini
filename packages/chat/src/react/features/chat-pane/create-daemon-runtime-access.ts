/**
 * @module create-daemon-runtime-access
 *
 * The client half of `@jini-ai/daemon/http`'s agent routes: a ready-made
 * `ChatPaneProps['runtimeAccess']` for one daemon. `chatPaneRoutes` mounts everything it calls.
 */
import { FETCH_TIMEOUT_MS } from '@jini-ai/core/net';

import type { ChatPaneAgent, ChatPaneRuntimeAccess } from './types.js';

/** Where the daemon is, and the fetch to call it with. */
export interface DaemonConnection {
  /** Origin (or same-origin path prefix) of the daemon's API; `''` for same-origin. */
  readonly baseUrl: string;
  /** Defaults to the global `fetch`. A host that must send a token or CSRF header passes its own. */
  readonly fetch?: typeof globalThis.fetch;
}

/** An agent-inventory call the daemon answered with a failure. */
export interface DaemonRequestError extends Error {
  readonly status: number;
  /** The server's error code, when it sent one. */
  readonly code?: string;
  readonly requestId?: string;
}

interface ServerErrorFields {
  readonly code?: string;
  readonly message?: string;
  readonly requestId?: string;
}

/** Reads the server's error out of `{ error: { code, message } }`, `{ error: '…' }` or `{ message }`. */
async function serverErrorFields(response: Response): Promise<ServerErrorFields> {
  // A proxy's HTML error page or an empty body carries nothing to repeat; the status still does.
  const body = (await response.json().catch(() => null)) as { error?: unknown; message?: string; code?: string } | null;
  if (body === null) return {};
  if (typeof body.error === 'string') return { message: body.error, ...(body.code === undefined ? {} : { code: body.code }) };
  return (body.error ?? body) as ServerErrorFields;
}

async function requestError(response: Response, call: string): Promise<DaemonRequestError> {
  const { code, message, requestId } = await serverErrorFields(response);
  const details = [code ?? `HTTP ${response.status}`, ...(requestId === undefined ? [] : [`request ID ${requestId}`])];
  const error = new Error(`${message ?? `The daemon could not answer ${call}`} (${details.join(', ')})`);
  return Object.assign(error, {
    status: response.status,
    ...(code === undefined ? {} : { code }),
    ...(requestId === undefined ? {} : { requestId }),
  });
}

/**
 * Builds a `ChatPaneProps['runtimeAccess']` bound to one daemon. Build it once (module scope or
 * `useMemo`): `ChatPane` reloads its inventory whenever this object changes.
 *
 * `daemonOnline` asks `GET /api/health`. Any answer below 500, a 401 or 403 included, means the
 * daemon is there; only a network failure, a timeout or a 5xx reads as offline. A signed-out person
 * therefore sees the server's sign-in error from `listAgents`, not "offline".
 */
export function createDaemonRuntimeAccess({ baseUrl, fetch }: DaemonConnection, _optional: Record<string, never> = {}): ChatPaneRuntimeAccess {
  const base = baseUrl.replace(/\/$/u, '');
  // Read per request rather than captured once, so a global installed after construction is used.
  const send = (path: string, init: RequestInit = {}): Promise<Response> =>
    (fetch ?? globalThis.fetch)(`${base}${path}`, { ...init, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS.QUICK) });
  const agents = async (path: string, init?: RequestInit): Promise<readonly ChatPaneAgent[]> => {
    const response = await send(path, init);
    if (!response.ok) throw await requestError(response, `${init?.method ?? 'GET'} ${path}`);
    // A 200 from the wrong server or a proxy page must not read as "no usable CLI".
    const body = (await response.json().catch(() => null)) as { agents?: unknown } | null;
    if (Array.isArray(body?.agents)) return body.agents as ChatPaneAgent[];
    const message = `${init?.method ?? 'GET'} ${path} answered without an agent list (HTTP ${response.status})`;
    throw Object.assign(new Error(message), { status: response.status });
  };
  return {
    listAgents: () => agents('/api/agents'),
    rescanAgents: () => agents('/api/agents/rescan', { method: 'POST' }),
    daemonOnline: async () => {
      try {
        return (await send('/api/health')).status < 500;
      } catch {
        // No answer at all (network failure or timeout) is exactly what "offline" reports.
        return false;
      }
    },
  };
}
