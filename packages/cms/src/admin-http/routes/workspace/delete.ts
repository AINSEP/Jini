import { defineJsonRoute, ok } from '@jini-ai/core/contracts/server';

import { authorizeWorkspaceManage, workspaceRefusal, WORKSPACES_PATH, type WorkspaceAdminRouteDeps, type WorkspaceRoutePrincipal } from './deps.js';

/** The target named by the request path. */
export interface WorkspaceDeleteInput { workspaceId: string }

/**
 * The host's workspace ports reject foreign ids before this handler runs, so every addressable
 * target is the workspace serving this request. Refuse it after authorization to preserve that
 * workspace regardless of the roster size; the domain retains its separate last-workspace guard.
 * The declared 204 remains part of the route contract.
 */
export const workspaceDeleteRoute = defineJsonRoute<WorkspaceDeleteInput, undefined, WorkspaceAdminRouteDeps, WorkspaceRoutePrincipal>({
  method: 'delete',
  path: `${WORKSPACES_PATH}/:workspaceId`,
  parse: (raw) => ok({ value: { workspaceId: String(raw.params.workspaceId ?? '') } }),
  handle: async ({ authorize }) => {
    await authorizeWorkspaceManage({ authorize });
    throw workspaceRefusal({
      status: 409,
      error: 'the workspace this server is bound to cannot be deleted while it is serving that workspace',
      code: 'BOUND_WORKSPACE',
    });
  },
}, { successStatus: 204 });
