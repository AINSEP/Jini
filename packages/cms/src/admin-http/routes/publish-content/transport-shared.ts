import type { JsonRouteAuthorize } from "@jini-ai/core/contracts/server";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { RouteRefusalError } from "@jini-ai/core/errors/route-refusal";
import { knownMappedErrorResponse, type MappedErrorClass } from "./route-helpers.js";

/**
 * @file Shared guards and error mapping for the publish-content TRANSPORT route specs (peers,
 * destination). One copy, so a route cannot drift from the others on the exact refusal body.
 * Import, backstop and blob routes also reuse the permission and principal checks here. The wire
 * bodies these routes answer with are Core's (`@jini-ai/core/contracts/site/cms-publish-content`).
 */

/** The principal fields these routes read: none beyond the host's own authorization (typed so the
 *  admin mount's session principal fits). */
export interface PublishRoutePrincipal { id: string }

/** A host-owned typed error class; the host injects the classes, the spec owns their status/code. */
export type PublishErrorClass = abstract new (...args: never[]) => Error;

/** One `catch` rung: which error class answers with which status and code. Order matters (first match wins). */
export interface PublishErrorMapping {
  readonly errorClass: PublishErrorClass;
  readonly status: number;
  readonly code: string;
}

/**
 * Refuses with the first matching rung's status and body. Unknown failures go to the host's error port.
 * @complexity O(t) in the mapping table length.
 */
export function rejectPublishError({ err, mappings }: { err: unknown; mappings: readonly PublishErrorMapping[] }, optional: { reporter?: Pick<ErrorReporter, "record"> | undefined } = {}): never {
  const table = mappings.map(({ errorClass, status, code }): MappedErrorClass => [errorClass, status, code]);
  const response = knownMappedErrorResponse({ err, table }, optional);
  if (response) throw new RouteRefusalError(response);
  throw err;
}

/**
 * Asks the host for one `publish_content.*` permission. These routes act on no single entity, so no
 * `entityId` scope is sent. A mount without an authorizer is a wiring bug, so it fails closed.
 * @complexity O(1) plus the injected authorizer.
 */
export async function authorizePublishContent(
  { authorize, permission, entityType }: { authorize: JsonRouteAuthorize | undefined; permission: string; entityType?: string },
  _optional: Record<string, never> = {},
): Promise<void> {
  if (!authorize) throw new Error("publish-content admin route has no authorizer");
  await authorize({ permission, ...(entityType === undefined ? {} : { entityType }) });
}

/** A request body as a field bag; an absent body reads as empty. @complexity O(1). */
export function bodyRecord({ body }: { body: unknown }, _optional: Record<string, never> = {}): Record<string, unknown> {
  return (body ?? {}) as Record<string, unknown>;
}

/** A path segment; Express always fills it, the `?? ""` mirrors the host's own `readRouteParam`. @complexity O(1). */
export function routeParam({ params, name }: { params: Record<string, string | undefined>; name: string }, _optional: Record<string, never> = {}): string {
  return String(params[name] ?? "");
}

/** The principal, or a fail-closed wiring error. */
export function principalOf({ context }: { context: PublishRoutePrincipal | undefined }, _optional: Record<string, never> = {}): PublishRoutePrincipal {
  if (!context) throw new Error("publish-content admin route has no authenticated principal");
  return context;
}
