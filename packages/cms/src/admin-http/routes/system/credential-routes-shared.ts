import { recordFailureCopy, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import { requireAdminAuthorize } from "../../authorize.js";
import { ToolInputError } from "@jini-ai/core";
import { ok, type JsonRouteAuthorize, type RouteInputContext, type Result } from "@jini-ai/core/contracts/server";
import { RouteRefusalError } from "@jini-ai/core/errors/route-refusal";

/**
 * @file Guards shared by the saved-credential route families (custom, source-control, publish):
 * the one authorization call every verb makes first, the store-error ladder, and the `:id` + body
 * reader. Each family keeps its own permission, entity type and error classes; the host owns the
 * store and its error classes, so they arrive as injected deps and are matched by identity here.
 */

/** A host-owned error class the ladder matches with `instanceof`; the class itself never leaves the host. */
export type CredentialErrorClass = abstract new (...args: never[]) => Error;

/** One rung of a family's store-error ladder: the class and the `{ error, detail }` answer it maps to. */
interface CredentialErrorRow { readonly type: CredentialErrorClass; readonly status: number; readonly error: string }

/** The four store errors every credential family throws; families with more add their own rows. */
export interface CredentialStoreErrorClasses {
  readonly validation: CredentialErrorClass;
  readonly duplicateLabel: CredentialErrorClass;
  readonly notFound: CredentialErrorClass;
  readonly secretStoreUnconfigured: CredentialErrorClass;
}

/** The common ladder, in the order the hand-written `sendStoreError` checked it. `extra` rows (e.g. a
 *  concurrent-modification 409) go right after validation, where that family's ladder had them.
 * @complexity O(1). */
export function credentialErrorRows(
  { classes }: { classes: CredentialStoreErrorClasses },
  { extra = [] }: { extra?: readonly CredentialErrorRow[] } = {},
): readonly CredentialErrorRow[] {
  return [
    { type: classes.validation, status: 400, error: "VALIDATION" },
    ...extra,
    { type: classes.duplicateLabel, status: 409, error: "DUPLICATE_LABEL" },
    { type: classes.notFound, status: 404, error: "NOT_FOUND" },
    { type: classes.secretStoreUnconfigured, status: 503, error: "SECRET_STORE_UNCONFIGURED" },
  ];
}

export const defaultCredentialRows = ({ deps }: { deps: { storeErrors: CredentialStoreErrorClasses } }, _optional: Record<string, never> = {}) => credentialErrorRows({ classes: deps.storeErrors });

const CREDENTIAL_FAILURE_COPY: ReadonlyMap<string, string> = new Map([
  ["KEY_IN_USE", "Remove this credential from the sites that still use it before deleting it."],
  ["VALIDATION", "Check the credential settings and try again."],
  ["DUPLICATE_LABEL", "Choose a label that is not already used by another credential."],
  ["NOT_FOUND", "This credential could not be found. Refresh the credential list."],
  ["SECRET_STORE_UNCONFIGURED", "Set up or restore the site key before changing credentials."],
  ["CONCURRENT_MODIFICATION", "This credential changed. Refresh it before making changes."],
]);

/** Translate only known store errors; unknown failures stay with the host's incident handler. */
export function credentialStoreRefusal({ err, rows }: { err: unknown; rows: readonly CredentialErrorRow[] }, { reporter }: { reporter?: Pick<ErrorReporter, "record"> | undefined } = {}): { status: number; body: { error: string; detail: string } } | undefined {
  // A key still used by another site is refused ahead of the family-specific classes.
  const row = err instanceof ToolInputError ? { status: 409, error: "KEY_IN_USE" }
    : rows.find((candidate) => err instanceof candidate.type);
  if (!row) return undefined;
  // A 4xx is the store's own caller-safe message and records nothing; a 503 answers fixed copy and an incident reference.
  if (row.status < 500) return { status: row.status, body: { error: row.error, detail: (err as Error).message } };
  const message = CREDENTIAL_FAILURE_COPY.get(row.error) ?? "Check the saved credential before trying again.";
  const detail = recordFailureCopy({ error: err, message, operation: "credentials.store", step: "Read or change credential" }, { reporter });
  return { status: row.status, body: { error: row.error, detail } };
}

/** Run one store step with the family ladder applied to anything it throws.
 * @complexity O(1) beyond `run`. */
export async function withCredentialStoreErrors<T>({ run, rows, reporter }: { run: () => Promise<T>; rows: readonly CredentialErrorRow[]; reporter?: Pick<ErrorReporter, "record"> | undefined }, _optional: Record<string, never> = {}): Promise<T> {
  try {
    return await run();
  } catch (err) {
    const refusal = credentialStoreRefusal({ err, rows }, { reporter });
    if (!refusal) throw err;
    throw new RouteRefusalError(refusal);
  }
}

/** The family's single permission check, asked before any store is reached. By-id verbs pass no
 *  `entityId`: the hand-written routes never named the credential to the authorizer.
 * @complexity O(1) beyond the host authorizer. */
export async function authorizeCredentials(
  { authorize, permission, entityType }: { authorize: JsonRouteAuthorize | undefined; permission: string; entityType: string },
  _optional: Record<string, never> = {},
): Promise<void> {
  await requireAdminAuthorize({ authorize, message: "credential route mounted with no authorizer" })({ permission, entityType });
}

/** A credential verb's input: the raw `:id` (as Express handed it, no fallback) and the body object. */
export interface CredentialRouteInput { readonly id: string; readonly body: Record<string, unknown> }

/** `req.params.id` and `req.body ?? {}`, exactly as the hand-written handlers read them.
 * @complexity O(1). */
export function credentialRouteInput(raw: RouteInputContext, _optional: Record<string, never> = {}): Result<CredentialRouteInput> {
  return ok({ value: { id: raw.params.id as string, body: (raw.body ?? {}) as Record<string, unknown> } });
}

/** `body[key]` copied only when the request supplied that key: an omitted key leaves the stored
 *  value alone, while an explicit `null` (a clear) survives like any other value.
 * @complexity O(k), k = keys. */
export function presentFields(
  { body, keys }: { body: Record<string, unknown>; keys: readonly string[] },
  _optional: Record<string, never> = {},
): Record<string, unknown> {
  return Object.fromEntries(keys.filter((key) => body[key] !== undefined).map((key) => [key, body[key]]));
}

/** Only project-bound creates start non-default; the store auto-defaults a first site row. */
export function credentialCreateInput({ deps, body }: {
  deps: { workspaceId: string; hasProjectStore: () => boolean }; body: Record<string, unknown>;
}, _optional: Record<string, never> = {}) {
  return {
    workspaceId: deps.workspaceId,
    label: body.label,
    connection: body.connection,
    isDefault: body.isDefault ?? (body.scope !== "site" && deps.hasProjectStore() ? false : undefined),
    scope: body.scope,
  };
}
