import { markOwnedRouteAnswer } from '@jini-ai/core/contracts/server';
import type { Principal } from '@jini-ai/core';
import {
  ClientFacingError, guardSameOrigin, jsonResponse, readJsonBody, readQuery, statusForError,
  type Server, type ServerHandler, type ServerRoute,
} from '@jini-ai/core/contracts/server';
import { createHostToolSessions, type HostToolSessions } from '../host-tool-sessions.js';
import type { DaemonRouteHost } from './route-host.js';
import { createLineStream } from './line-stream.js';
import { streamFailureReporter, writeToolExecution } from './tool-execution-stream.js';

export { createHostToolSessions };
export type { HostToolScope, HostToolSessionInfo, HostToolSession, HostToolSessions, HostToolSessionsRequired } from '../host-tool-sessions.js';
type Pad = Record<string, never>;
export const HOST_TOOL_SESSIONS_PATH = '/api/host-tool-sessions';
export interface HostToolSessionRoutesRequired {
  readonly sessions: HostToolSessions;
  readonly host: DaemonRouteHost;
  /** Reuse the adapter's owner/site-session authentication. Never read a caller-asserted principal. */
  readonly authenticate: (required: { request: Request }, optional?: Pad) => Principal | null | Promise<Principal | null>;
}
type Call = Parameters<ServerHandler>[0] & { principal: Principal };

function fail({ code, message }: { code: 'BAD_REQUEST' | 'UNAUTHORIZED'; message: string }, _optional: Pad = {}): never {
  throw new ClientFacingError({ apiError: { code, message } });
}
function stringField({ body, key }: { body: Record<string, unknown>; key: string }, _optional: Pad = {}): string {
  const value = body[key];
  if (typeof value !== 'string' || !value.trim()) return fail({ code: 'BAD_REQUEST', message: `${key} must be a nonempty string` });
  return value;
}
async function readBody({ request, host }: { request: Request; host: DaemonRouteHost }, _optional: Pad = {}): Promise<Record<string, unknown>> {
  const read = await readJsonBody({ request }, { maxBytes: host.jsonBodyMaxBytes });
  if (!read.ok) throw new ClientFacingError({ apiError: read.error });
  if (!read.value || typeof read.value !== 'object' || Array.isArray(read.value)) return fail({ code: 'BAD_REQUEST', message: 'body must be an object' });
  return read.value as Record<string, unknown>;
}
function scopeFields({ body }: { body: Record<string, unknown> }, _optional: Pad = {}): { workspaceId: string; runId: string } {
  return { workspaceId: stringField({ body, key: 'workspaceId' }), runId: stringField({ body, key: 'runId' }) };
}

function authenticated(
  { deps, handle }: { deps: HostToolSessionRoutesRequired; handle: (call: Call) => Promise<Response> }, _optional: Pad = {},
): ServerHandler {
  return async call => {
    try {
      // Authentication precedes parsing so a forged or expired owner session cannot buffer a tool input.
      const principal = await deps.authenticate({ request: call.request });
      if (!principal?.id) return fail({ code: 'UNAUTHORIZED', message: 'An authenticated owner session is required.' });
      const header = (name: string) => call.request.headers.get(name) ?? undefined;
      const origin = guardSameOrigin({ req: { headers: { host: header('host'), origin: header('origin'), 'sec-fetch-site': header('sec-fetch-site') } }, origin: deps.host.context });
      if (!origin.ok) throw new ClientFacingError({ apiError: origin.error });
      return await handle({ ...call, principal });
    } catch (error) {
      const apiError = error instanceof ClientFacingError ? error.apiError : deps.host.reportInternalError({
        report: { source: 'host-tool-session', error }, logSource: 'host-tool-session', message: 'The tool session request could not be completed.',
      });
      const answer = jsonResponse({ status: statusForError({ error: apiError }), body: { error: apiError } }, { headers: { 'cache-control': 'no-store' } });
      return markOwnedRouteAnswer({ answer, outcome: error instanceof ClientFacingError ? 'refused' : 'incident' });
    }
  };
}

function executeGrant(
  { deps }: { deps: HostToolSessionRoutesRequired }, _optional: Pad = {},
): (call: Call) => Promise<Response> {
  return async ({ request, params, principal }) => {
    const body = await readBody({ request, host: deps.host });
    const scope = scopeFields({ body });
    const session = deps.sessions.resolve({ ...scope, principal, id: params.grantId ?? '' });
    // executionId stays a required wire field (the remote client correlates and cancels by it),
    // so it is still validated here; the local writer never reads it, so it is not forwarded.
    stringField({ body, key: 'executionId' });
    const toolId = stringField({ body, key: 'toolId' });
    const stream = createLineStream({ scheduler: deps.host.scheduler, signal: request.signal });
    // The existing wire writer preserves surface/call ordering and never retries uncertain writes.
    void writeToolExecution({ stream, executor: session.executor, call: {
      toolId, input: body.input, principal, run: { id: session.runId },
    } }, { reportFailure: streamFailureReporter(deps.host, { source: 'host-tool-session' }) });
    return stream.response;
  };
}

/** Framework-neutral routes; the adapter owns session authentication, scope authorization and tool gates. */
export function hostToolSessionRoutes(deps: HostToolSessionRoutesRequired, _optional: Pad = {}): ServerRoute[] {
  const { sessions, host } = deps;
  const path = HOST_TOOL_SESSIONS_PATH;
  return [
    { method: 'POST', path, handler: authenticated({ deps, handle: async ({ request, principal }) => {
      const body = await readBody({ request, host });
      const session = await sessions.issue({ ...scopeFields({ body }), principal }, { signal: request.signal });
      return jsonResponse({ status: 201, body: session }, { headers: { 'cache-control': 'no-store' } });
    } }) },
    { method: 'GET', path: `${path}/:grantId/tools`, handler: authenticated({ deps, handle: async ({ request, params, principal }) => {
      const session = sessions.resolve({ ...scopeFields({ body: readQuery({ request }) }), principal, id: params.grantId ?? '' });
      return jsonResponse({ status: 200, body: { tools: session.registry.list({}) } }, { headers: { 'cache-control': 'no-store' } });
    } }) },
    { method: 'POST', path: `${path}/:grantId/executions`, handler: authenticated({ deps, handle: executeGrant({ deps }) }) },
    { method: 'DELETE', path: `${path}/:grantId`, handler: authenticated({ deps, handle: async ({ request, params, principal }) => {
      await sessions.revoke({ ...scopeFields({ body: readQuery({ request }) }), principal, id: params.grantId ?? '' });
      return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
    } }) },
  ];
}

export function registerHostToolSessionRoutes(
  { app, ...deps }: HostToolSessionRoutesRequired & { app: Server }, _optional: Pad = {},
): void {
  for (const route of hostToolSessionRoutes(deps)) app.route(route);
}
