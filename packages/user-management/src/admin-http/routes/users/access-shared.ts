import type { JsonRouteAuthorize } from "@jini-ai/core/contracts/server";
import { rejectRoute } from "@jini-ai/core/errors/route-refusal";
import { parseExpectedVersion, RecordVersionConflictError, versionConflictBody } from "@jini-ai/core/optimistic-concurrency";

import {
  IdentityConflictError, PermissionUnknownError,
} from "../../../core/errors.js";
import type { AuthServiceDeps } from "@jini-ai/core/contracts/site/user-management-server";
import { USER_FORBIDDEN, USER_NOT_FOUND, USER_VALIDATION, type UserErrorRung } from "./shared.js";

/**
 * @file Shared guards and error mapping for the role/policy admin route specs (the users family's
 * access half: roles, policies and a policy's permission rows).
 *
 * Every write here is authorized by the identity service itself (`role.manage`, checked inside
 * `createRole`/`updatePolicy`/…), never by the route — so these specs ask the host's `authorize`
 * port nothing; a refusal arrives as `IdentityForbiddenError` and maps to the same 403 body the
 * hand-written routes wrote. Each hand-written route had its own `instanceof` ladder; each spec
 * keeps its exact ladder (same rungs, same order) as a small mapping list, and anything unmapped is
 * rethrown so the host answers it as its redacted 500.
 */

/**
 * Assembles the identity services' deps bag. Injected as a thunk because the bag is the host's
 * (it binds the host's rename port among others) and the hand-written routes assembled it per
 * request, inside their `try` — a failure assembling it is therefore mapped/500'd like any other.
 */
export type IdentityServiceDepsFn = () => AuthServiceDeps;

/** The two fields every service-backed role/policy route reads. */
export interface AccessServiceRouteDeps {
  workspaceId: string;
  identityServiceDeps: IdentityServiceDepsFn;
}

/** A stale role/policy basis retains Core's version details; user profiles omit them. */
export const ACCESS_VERSION_CONFLICT: UserErrorRung = {
  matches: ({ err }) => err instanceof RecordVersionConflictError, status: 409, code: "VERSION_CONFLICT",
  details: ({ err }) => versionConflictBody({ error: err as RecordVersionConflictError }).details,
};

export const ACCESS_CREATE_ERRORS = [USER_FORBIDDEN, USER_VALIDATION] as const;
export const ACCESS_UPDATE_ERRORS = [ACCESS_VERSION_CONFLICT, USER_FORBIDDEN, USER_VALIDATION, USER_NOT_FOUND] as const;

/**
 * The optional `expectedVersion` an identity editor PATCH carries. Absent stays absent (legacy
 * clients keep working); present must be a non-negative integer, else `400 VALIDATION_ERROR` —
 * a mistyped basis is never read as "no basis". @complexity O(1).
 */
export function accessExpectedVersion({ value }: { value: unknown }, _optional: Record<string, never> = {}): number | undefined {
  try {
    return parseExpectedVersion({ value });
  } catch (err) {
    // parseExpectedVersion throws only for a malformed basis; its message names the field.
    return rejectRoute({ status: 400, error: (err as Error).message, code: "VALIDATION_ERROR" });
  }
}

/** A still-referenced delete target: name the id field the client sent. */
export function accessConflictOn({ field }: { field: string }, _optional: Record<string, never> = {}): UserErrorRung {
  return { matches: ({ err }) => err instanceof IdentityConflictError, status: 409, code: "RESOURCE_CONFLICT", details: () => ({ field }) };
}

/** Echo the raw requested permission; an absent value still drops out during JSON serialization. */
export function accessPermissionUnknown({ requested }: { requested: unknown }, _optional: Record<string, never> = {}): UserErrorRung {
  return { matches: ({ err }) => err instanceof PermissionUnknownError, status: 400, code: "PERMISSION_UNKNOWN", details: () => ({ permission: requested }) };
}

/**
 * The role/policy READ routes (list-roles, list-policies, list-policy-permissions) are the
 * exception to "the service owns the gate": they have no identity transition to call, so they ask
 * the host's `authorize` port for `role.manage` themselves — with no `entityType` and no entity
 * scope, exactly the params the hand-written `deps.authorize` call sent. A mount without an
 * authorizer is a wiring bug, so it fails closed. @complexity O(1) plus the injected authorizer.
 */
export async function authorizeRoleManage({ authorize }: { authorize: JsonRouteAuthorize | undefined }, _optional: Record<string, never> = {}): Promise<void> {
  if (!authorize) throw new Error("users admin route has no authorizer");
  await authorize({ permission: "role.manage" });
}

/** One path segment; Express always fills it, the `?? ""` keeps the hand-written guard (an absent id
 *  becomes an honest not-found from the service, never a wildcard). @complexity O(1). */
export function accessPathParam({ params, name }: { params: Record<string, string | undefined>; name: string }, _optional: Record<string, never> = {}): string {
  return String(params[name] ?? "");
}

/** The untyped JSON body as a record (`req.body ?? {}`). @complexity O(1). */
export function accessBody({ body }: { body: unknown }, _optional: Record<string, never> = {}): Record<string, unknown> {
  return (body ?? {}) as Record<string, unknown>;
}

/** An optional string field: `undefined` means "absent / leave unchanged", anything else is coerced. @complexity O(1). */
export function optionalString({ value }: { value: unknown }, _optional: Record<string, never> = {}): string | undefined {
  return value !== undefined ? String(value) : undefined;
}
