/**
 * @module resource-request
 *
 * Request-parsing and workspace-root helpers shared by the route packs that turn a caller's
 * `resourceRef`/`detail` into a working directory: `host-tools.ts`'s open-in route and
 * `terminals.ts`'s create route. Both previously inlined the same `detail` validation and the
 * same "resolve the root, map a {@link WorkspaceRootDeniedError} to `NOT_FOUND`, rethrow anything
 * else" block; this file is that one copy. Not re-exported from the package barrel.
 */
import { withoutUndefined } from '@jini-ai/core/records';
import { createApiError } from '@jini-ai/protocol';
import { err, ok, validationError, type Result, type RouteInputContext } from '@jini-ai/core/contracts/server';
import { resolveWorkspaceRoot, WorkspaceRootDeniedError, type WorkspaceRootResolver } from './workspace-root.js';

/** Reads an optional body field that, when present, must be a non-empty string; refuses with `<field> must be a non-empty string when provided`. */
export function readOptionalNonEmptyString({ body, field }: { readonly body: Readonly<Record<string, unknown>>; readonly field: string }): Result<string | undefined> {
  const value = body[field];
  if (value === undefined) return ok({ value: undefined });
  if (typeof value !== 'string' || value.length === 0) {
    return err({ error: validationError({ message: `${field} must be a non-empty string when provided` }) });
  }
  return ok({ value });
}

/** Reads an optional body field that, when present, must be `typeof 'number'` (NaN/Infinity included — see the terminals pin tests); refuses with `<field> must be a number when provided`. */
export function readOptionalNumber({ body, field }: { readonly body: Readonly<Record<string, unknown>>; readonly field: string }): Result<number | undefined> {
  const value = body[field];
  if (value === undefined || typeof value === 'number') return ok({ value });
  return err({ error: validationError({ message: `${field} must be a number when provided` }) });
}

/**
 * Resolves `resourceRef`/`detail` to a working directory through `resolver`. A denial
 * ({@link WorkspaceRootDeniedError}, which the zero-config `denyAllWorkspaceRoots` default always
 * produces) becomes a generic `NOT_FOUND`; any other resolver failure is rethrown unchanged so the
 * transport's internal-error path handles it rather than disguising it as a missing resource.
 */
export async function resolveResourceRoot(
  { resourceRef, detail }: { readonly resourceRef: string; readonly detail?: string | undefined },
  { resolver }: { readonly resolver: WorkspaceRootResolver },
): Promise<Result<string>> {
  try {
    return ok({ value: await resolveWorkspaceRoot({ request: { resourceRef, ...withoutUndefined({ source: { detail } }) } }, { resolver }) });
  } catch (error) {
    if (error instanceof WorkspaceRootDeniedError) {
      return err({ error: createApiError({ code: 'NOT_FOUND', message: `resource "${resourceRef}" was not found` }) });
    }
    throw error;
  }
}

/** The raw id path value; whitespace is accepted to preserve the route contract. */
export function parseIdParam({ params }: RouteInputContext, _optional: Record<string, never> = {}): Result<string> {
  const id = params.id;
  return typeof id === 'string' && id.length > 0 ? ok({ value: id }) : err({ error: validationError({ message: 'id must be a non-empty path parameter' }) });
}
