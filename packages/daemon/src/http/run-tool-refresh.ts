/**
 * @module http/run-tool-refresh
 * Lets a run's stdio tool bridge notice tool servers connected after it started. Read-only: it
 * names tool ids and grants nothing. Every describe and call still goes through the run's own
 * catalog, executor and approval checks.
 */
import { jsonResponse } from '@jini-ai/core/contracts/server';
import { authorizeRunBearer, type RunScopedCaller, type RunScopedCallerResolver } from '../run-credentials.js';
import { gated, type DaemonRoute } from './route-table.js';

export const RUN_FEDERATED_TOOLS_PATH = '/api/run-tools/federated';

export interface RunToolRefreshHttpDeps {
  /** The live registry that issued the run's bridge credential. Proxy credentials do not resolve. */
  readonly runScopedCallers: RunScopedCallerResolver;
  /** The federated tool ids this run may ALREADY execute; never the process-wide roster when the
   * run has a narrower view. `undefined` means the run has no view. */
  readonly federatedToolIds: (caller: RunScopedCaller) => readonly string[] | undefined;
}

// Bearer-scoped tool IDs and refusals are specific to the live run at the time of the request.
const cacheHeaders = { 'cache-control': 'no-store' };

const refusal = ({ status, code, message }: { readonly status: number; readonly code: string; readonly message: string }): Response =>
  jsonResponse({ status, body: { error: { code, message } } }, { headers: cacheHeaders });

/** The run comes from the credential alone: the request has no run or principal to choose.
 * Mount behind the host's daemon gate and let that gate allow this GET for live run credentials.
 * @complexity O(n) in the ids the host returns. */
export function runToolRefreshRoutes({ runScopedCallers, federatedToolIds }: RunToolRefreshHttpDeps, _optional: Record<string, never> = {}): DaemonRoute[] {
  return [gated({
    route: {
      method: 'GET', path: RUN_FEDERATED_TOOLS_PATH,
      handler: async ({ request }) => {
        const decision = authorizeRunBearer({ authorization: request.headers.get('authorization') ?? undefined, runScopedCallers });
        if (!decision.allowed) return refusal({ status: 401, code: 'UNAUTHENTICATED', message: 'a live run credential is required' });
        const toolIds = federatedToolIds(decision.caller);
        // Missing views must never fall back to the host's global list.
        if (toolIds === undefined) return refusal({ status: 404, code: 'NOT_FOUND', message: 'run tool view is unavailable' });
        return jsonResponse({ status: 200, body: { toolIds } }, { headers: cacheHeaders });
      },
    },
    gates: [{ name: 'require-auth' }],
  })];
}
