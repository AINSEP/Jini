import { recordFailureCopy, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import { defineJsonRoute, ok, type RouteInputContext } from "@jini-ai/core/contracts/server";
import { rejectRoute } from "@jini-ai/core/errors/route-refusal";
import { ForbiddenError, PlanStaleError, TokenAlreadyRedeemedError, TokenExpiredError } from "@jini-ai/core/gated-mutations";
import { ceremonyPrincipal, ceremonyFields, parseCeremonyBody, preAuthorizeCeremony } from "../ceremony-shared.js";

/**
 * @file ADR-041 §4 / ADR-043 — `POST /api/admin/v1/database/migrate-forward/{plan,confirm,execute}`
 * (the gated migrate-forward ceremony). `plan`/`confirm` are gated by `database.read` inside the
 * gated-mutation gateway; `execute` by `database.migrate`, pre-checked here (AUD-001) and re-checked
 * by the gateway. The host binds each step to its gateway, migrate-forward hooks, operation lock
 * and `@jini-ai/db/recovery/migrate-forward-execute`; these specs own the HTTP rules: the body
 * checks, the pre-authorization order and the error → status ladder.
 */

/** `database.migrate` — the permission `execute` pre-checks (and the gateway re-checks). */
const MIGRATE_PERMISSION = "database.migrate";

/** A thrown-error class the ladder maps by `instanceof`. */
type MigrateForwardErrorClass = abstract new (...args: never[]) => Error;

/** The database package's two execute refusals, injected (the spec never imports the database runtime). */
interface MigrateForwardErrorClasses {
  restorePointUnavailable: MigrateForwardErrorClass;
  migrationInFlight: MigrateForwardErrorClass;
}

/** Fields every step reads: its error classes and the host's missing-session diagnosis. */
interface MigrateForwardStepDeps {
  migrateForwardErrors: MigrateForwardErrorClasses;
  /** The host's own missing-session message, so its incident log names the miswiring. */
  missingPrincipalMessage: string;
}

/** `plan`: the gateway plan over the host's migrate-forward hooks. */
export interface DatabaseMigrateForwardPlanRouteDeps extends MigrateForwardStepDeps {
  planMigrateForward: (required: { principalId: string }) => Promise<unknown>;
}

/** `confirm`: the gateway confirm over the confirm-only hooks (mints the token). */
export interface DatabaseMigrateForwardConfirmRouteDeps extends MigrateForwardStepDeps {
  confirmMigrateForward: (required: { principalId: string; planId: string; planHash: string }) => Promise<{ confirmationToken: string }>;
}

/** `execute`: the gateway's instance-scoped pre-check and the locked migrate-forward execution. */
export interface DatabaseMigrateForwardExecuteRouteDeps extends MigrateForwardStepDeps {
  authorizeMigrateForward: (required: { principalId: string; permission: string }) => Promise<{ allowed: boolean; reason: string }>;
  executeMigrateForward: (required: { principalId: string; confirmationToken: string }) => Promise<unknown>;
}

/** The principal fields these routes read: the id, as the ceremony's actor. */
interface DatabaseMigrateForwardPrincipal { id: string }

/** The raw JSON body; validated in `handle`, after the principal (and `execute`'s pre-check). */
type DatabaseMigrateForwardInput = RouteInputContext["body"];

/** Ordered conflicts; the dynamic forbidden reason is handled before this fixed 409 list. */
const FAILURE_COPY = {
  AGENT_CANNOT_CONFIRM: "A person with database migration permission must approve this migration.",
  PLAN_STALE: "The database changed after planning. Create a new migration plan.",
  TOKEN_EXPIRED: "The migration approval expired. Confirm the plan again.",
  TOKEN_ALREADY_REDEEMED: "This migration approval was already used. Check the migration status.",
  RESTORE_POINT_UNAVAILABLE: "Create a restore point before migrating the database.",
  OPERATION_IN_FLIGHT: "A database migration is running. Wait for it to finish.",
} as const;

function conflictsFor({ errors }: { errors: MigrateForwardErrorClasses }, _optional: Record<string, never> = {}): readonly (readonly [MigrateForwardErrorClass, keyof typeof FAILURE_COPY])[] {
  return [
    [PlanStaleError, "PLAN_STALE"],
    [TokenExpiredError, "TOKEN_EXPIRED"],
    [TokenAlreadyRedeemedError, "TOKEN_ALREADY_REDEEMED"],
    [errors.restorePointUnavailable, "RESTORE_POINT_UNAVAILABLE"],
    [errors.migrationInFlight, "OPERATION_IN_FLIGHT"],
  ];
}

/**
 * Runs one step; a laddered failure refuses with `{ error: <message>, code }`, anything else (our own
 * refusals included) is rethrown unchanged so the host answers it (its redacted 500 for the unexpected).
 * @complexity O(1): a fixed six-rung ladder.
 */
async function runStep<T>({ deps, step }: { deps: MigrateForwardStepDeps; step: () => Promise<T> }, { reporter }: { reporter?: Pick<ErrorReporter, "record"> | undefined } = {}): Promise<T> {
  try {
    return await step();
  } catch (err) {
    if (err instanceof ForbiddenError) rejectRoute({ status: 403, error: recordFailureCopy({ error: err, step: "Prepare or apply database migration", operation: "http.route", message: FAILURE_COPY.AGENT_CANNOT_CONFIRM }, { reporter }), code: err.reasonCode });
    const conflict = conflictsFor({ errors: deps.migrateForwardErrors }).find(([cls]) => err instanceof cls);
    if (!conflict) throw err;
    return rejectRoute({ status: 409, error: recordFailureCopy({ error: err, step: "Prepare or apply database migration", operation: "http.route", message: FAILURE_COPY[conflict[1]] }, { reporter }), code: conflict[1] });
  }
}

/** `POST …/migrate-forward/plan` — the body is ignored; the gateway plans from live state. */
export const databaseMigrateForwardPlanRoute = defineJsonRoute<DatabaseMigrateForwardInput, unknown, DatabaseMigrateForwardPlanRouteDeps, DatabaseMigrateForwardPrincipal>({
  method: "post",
  path: "/api/admin/v1/database/migrate-forward/plan",
  parse: parseCeremonyBody,
  handle: ({ deps, context }, { reporter } = {}) => runStep({ deps, step: async () => {
    const principal = ceremonyPrincipal({ context, deps });
    return ok({ value: await deps.planMigrateForward({ principalId: principal.id }) });
  } }, { reporter }),
});

/** `POST …/migrate-forward/confirm` — answers only `{ confirmationToken }`. */
export const databaseMigrateForwardConfirmRoute = defineJsonRoute<DatabaseMigrateForwardInput, { confirmationToken: string }, DatabaseMigrateForwardConfirmRouteDeps, DatabaseMigrateForwardPrincipal>({
  method: "post",
  path: "/api/admin/v1/database/migrate-forward/confirm",
  parse: parseCeremonyBody,
  handle: ({ input, deps, context }, { reporter } = {}) => runStep({ deps, step: async () => {
    const principal = ceremonyPrincipal({ context, deps });
    const { planId, planHash } = ceremonyFields({ input });
    if (typeof planId !== "string" || typeof planHash !== "string") {
      rejectRoute({ status: 400, error: "'planId' and 'planHash' (strings) are required", code: "VALIDATION_ERROR" });
    }
    const record = await deps.confirmMigrateForward({ principalId: principal.id, planId, planHash });
    return ok({ value: { confirmationToken: record.confirmationToken } });
  } }, { reporter }),
});

/**
 * AUD-001: authorize before any lock acquisition (and before the body is read). The host binds the
 * pre-check through the gateway's `authorizeForHooks` with `scopeKind: "instance"` so it agrees with
 * what execute's own internal check decides (a workspace-scoped check would let a
 * workspace-scoped-but-not-instance-authorized caller briefly hold the lock).
 * @complexity O(1) plus the injected pre-check.
 */

/** `POST …/migrate-forward/execute` — pre-authorized, then the host's locked execution. */
export const databaseMigrateForwardExecuteRoute = defineJsonRoute<DatabaseMigrateForwardInput, unknown, DatabaseMigrateForwardExecuteRouteDeps, DatabaseMigrateForwardPrincipal>({
  method: "post",
  path: "/api/admin/v1/database/migrate-forward/execute",
  parse: parseCeremonyBody,
  handle: ({ input, deps, context }, { reporter } = {}) => runStep({ deps, step: async () => {
    const principal = ceremonyPrincipal({ context, deps });
    await preAuthorizeCeremony({ authorize: input => deps.authorizeMigrateForward(input), principalId: principal.id, permission: MIGRATE_PERMISSION, code: "FORBIDDEN" });
    const { confirmationToken } = ceremonyFields({ input });
    if (typeof confirmationToken !== "string") rejectRoute({ status: 400, error: "'confirmationToken' (string) is required", code: "VALIDATION_ERROR" });
    return ok({ value: await deps.executeMigrateForward({ principalId: principal.id, confirmationToken }) });
  } }, { reporter }),
});
