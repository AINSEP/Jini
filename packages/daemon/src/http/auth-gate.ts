/**
 * @file The `require-auth` gate shared by the route lists that take a `requireAuth` hook.
 */
import { jsonErrorResponse, type ServerMiddleware } from '@jini-ai/core/contracts/server';
import { gated, type DaemonRoute } from './route-table.js';
import type { RunHttpDeps, RunAuthDecision } from './runs.js';

/** Where the gate leaves whoever `requireAuth` identified, for the handler behind it. */
export const CALLER_LOCAL = 'jiniRunCaller';

function requireAuthMiddleware(
  { requireAuth, onError }: { readonly requireAuth: NonNullable<RunHttpDeps['requireAuth']>; readonly onError: (required: { readonly error: unknown }) => Response },
): ServerMiddleware {
  return async ({ request, locals, next }) => {
    let decision: RunAuthDecision;
    try {
      decision = await requireAuth({ request });
    } catch (error) {
      return onError({ error });
    }
    if (!decision.ok) return jsonErrorResponse({ error: decision.error });
    locals[CALLER_LOCAL] = decision.caller;
    return next();
  };
}

/** Puts the host's auth check in front of each route's own gates. `onError` answers a hook that threw. */
export function authGated(
  { routes, requireAuth, onError }: {
    readonly routes: readonly DaemonRoute[];
    readonly requireAuth: NonNullable<RunHttpDeps['requireAuth']>;
    readonly onError: (required: { readonly error: unknown }) => Response;
  },
  _optional: Record<string, never> = {},
): DaemonRoute[] {
  const gate = { name: 'require-auth', middleware: requireAuthMiddleware({ requireAuth, onError }) } as const;
  return routes.map((route) => ({ ...gated({ route, gates: [gate] }), gates: [gate.name, ...route.gates] }));
}
