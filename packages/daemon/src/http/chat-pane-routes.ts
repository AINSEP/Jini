/**
 * @file The server half of a ready-made chat pane: the agent, liveness and attachment routes that
 * `createDaemonChatPaneProps` (`@jini-ai/chat/react/chat-pane`) calls, every one behind the host's
 * `requireAuth`. Run routes are separate (`runRoutes`).
 *
 * Attachment lookup is deliberately not here: `attachmentLookupRoutes` takes `ownerId` from the
 * request body, so it is for a trusted host process and must never be offered to a browser.
 *
 * A browser host needs no working-directory route: `ChatPane`'s `workingDirectoryAccess` is a
 * client-side port (a desktop preload bridge, or the browser's directory picker).
 */
import { createApiErrorResponse } from '@jini-ai/protocol';
import { jsonResponse, withRouteMiddleware, type ServerMiddleware } from '@jini-ai/core/contracts/server';
import { agentRoutes, type AgentsHttpDeps } from './agents.js';
import { attachmentCleanupRoutes, attachmentUploadRoutes } from './attachment-routes.js';
import type { AttachmentsHttpDeps } from './attachments.js';
import { authGated, CALLER_LOCAL } from './auth-gate.js';
import { apiHealthRoute, type HealthHttpDeps } from './health.js';
import type { DaemonRouteHost } from './route-host.js';
import { gatedJsonRoute, type DaemonRoute } from './route-table.js';
import type { RunHttpDeps } from './runs.js';

const OWNER_LOCAL = 'jiniAttachmentOwner';

/** Says whose files an upload is, from whoever `requireAuth` identified. It must not read the request body. */
export type ChatPaneOwnerIdFor = (required: { readonly caller: unknown; readonly request: Request }) => string;

/**
 * Each of `agents`, `health` and `attachments` is written out, as deps or as `false`. Pass
 * `health: false` when the host already serves `GET /api/health`. `ownerIdFor` is required with
 * attachments, so files cannot be stored with no owner; a single-user host returns a constant.
 */
export type ChatPaneRoutesDeps = {
  /** Checked before every route here. It must not read the request body. There is no default. */
  readonly requireAuth: NonNullable<RunHttpDeps['requireAuth']>;
  readonly agents: AgentsHttpDeps | false;
  readonly health: HealthHttpDeps | false;
} & (
  | { readonly attachments: false; readonly ownerIdFor?: ChatPaneOwnerIdFor }
  | { readonly attachments: Omit<AttachmentsHttpDeps, 'resolveOwnerId'>; readonly ownerIdFor: ChatPaneOwnerIdFor }
);

export interface ChatPaneRouteLists {
  /** Mount as any JSON routes, behind the host's JSON parser. */
  readonly routes: DaemonRoute[];
  /** Mount where no parser has read the body: `mountRoutes({ app, routes }, { rawBody: true })`. */
  readonly rawBodyRoutes: DaemonRoute[];
}

function internalFailure({ host, source, error, message }: { readonly host: DaemonRouteHost; readonly source: string; readonly error: unknown; readonly message: string }): Response {
  const failure = host.reportInternalError({ report: { source, error }, logSource: source, message });
  return jsonResponse({ status: 500, body: createApiErrorResponse({ error: failure }) });
}

/** Refuses an attachment request with no owner before its body is read. */
function ownerMiddleware({ ownerIdFor, host }: { readonly ownerIdFor: ChatPaneOwnerIdFor; readonly host: DaemonRouteHost }): ServerMiddleware {
  return async ({ request, locals, next }) => {
    try {
      const ownerId = ownerIdFor({ caller: locals[CALLER_LOCAL], request });
      if (!ownerId) throw new Error('ownerIdFor returned no owner id');
      locals[OWNER_LOCAL] = ownerId;
    } catch (error) {
      return internalFailure({ host, source: 'chat-pane-attachment-owner', error, message: 'The server could not tell whose file this is, so nothing was changed. Copy the request ID and report this problem.' });
    }
    return next();
  };
}

function attachmentLists({ deps, host }: { readonly deps: ChatPaneRoutesDeps; readonly host: DaemonRouteHost }): ChatPaneRouteLists {
  if (deps.attachments === false) return { routes: [], rawBodyRoutes: [] };
  const owner = ownerMiddleware({ ownerIdFor: deps.ownerIdFor, host });
  const owned = (route: DaemonRoute): DaemonRoute => ({ ...withRouteMiddleware({ route, middleware: [owner] }), gates: route.gates });
  // The owner step is not a per-owner check on cleanup: `deleteUnclaimed` checks only the batch and paths.
  const call = {
    host,
    deps: { ...deps.attachments, resolveOwnerId: ({ locals }: { readonly locals: Record<string, unknown> }) => locals[OWNER_LOCAL] as string },
  };
  return { routes: attachmentCleanupRoutes(call).map(owned), rawBodyRoutes: attachmentUploadRoutes(call).map(owned) };
}

/**
 * The routes a `ChatPane` needs from a daemon. Both lists are plain arrays: a host that wants to
 * change one piece filters it out and mounts its own.
 */
export function chatPaneRoutes({ deps, host }: { readonly deps: ChatPaneRoutesDeps; readonly host: DaemonRouteHost }, _optional: Record<string, never> = {}): ChatPaneRouteLists {
  const attachments = attachmentLists({ deps, host });
  const routes = [
    ...(deps.agents === false ? [] : agentRoutes({ deps: deps.agents, host })),
    ...(deps.health === false ? [] : [gatedJsonRoute({ spec: apiHealthRoute, deps: deps.health, host })]),
    ...attachments.routes,
  ];
  const gate = (list: readonly DaemonRoute[]): DaemonRoute[] => authGated({
    routes: list,
    requireAuth: deps.requireAuth,
    onError: ({ error }) => internalFailure({ host, source: 'chat-pane-auth', error, message: 'Your sign-in could not be checked, so nothing was changed. Copy the request ID and report this problem.' }),
  });
  return { routes: gate(routes), rawBodyRoutes: gate(attachments.rawBodyRoutes) };
}
