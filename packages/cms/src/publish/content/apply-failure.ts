import { redactSecrets } from "@jini-ai/core/redaction";
import { recordFailureCopy, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import { ForbiddenError } from "../../core/index.js";

import { BLOCKED_PUBLISH_ITEM_MESSAGE, PublishContentApplyRowError } from "../transfer/index.js";
import type { PublishContentOutcomeRow } from "./plan-rows.js";
import type { PublishContentHandler } from "./type-registry.js";

/**
 * How {@link applyOneRow} should report a failure raised by `handler.apply()` — the row's downgraded
 * outcome plus its operator-facing reason — or `null` for a genuine failure that must abort the run.
 *
 * Any type may opt one of its own failures into a downgrade by raising
 * {@link PublishContentApplyRowError}; a handler whose errors predate it (`post`/`page`) names them
 * through its own `isApplyConflict`. See `apply-row.ts`'s header for why the two are phrased differently.
 *
 * A permission refusal from `executeCommand` (`ForbiddenError`) is `blocked` for every type: the
 * gateway authorizes before it writes, so the refused command wrote nothing, and one row the
 * operator (or a publishing grant) may not write must not abort everything else.
 *
 * @complexity O(1).
 */
function classifyApplyRowFailure(
  { error, handler }: { error: unknown; handler: PublishContentHandler },
  { reporter }: { reporter?: Pick<ErrorReporter, "record"> | undefined } = {},
): { outcome: "conflict" | "blocked"; reason: string } | null {
  const copy = (message: string): string => recordFailureCopy({ error, message, operation: "publish.apply", step: "Apply published item" }, { reporter });
  if (error instanceof PublishContentApplyRowError) {
    return { outcome: error.rowOutcome, reason: copy(publishRowErrorMessage({ error })) };
  }
  if (error instanceof ForbiddenError) {
    return { outcome: "blocked", reason: copy("The publishing account does not have permission to write this item.") };
  }
  if (handler.isApplyConflict?.(error)) {
    return {
      outcome: "conflict",
      reason: copy("The destination item changed during publishing. Refresh the plan before applying again."),
    };
  }
  return null;
}

function publishRowErrorMessage({ error }: { error: PublishContentApplyRowError }): string {
  if (error.rowOutcome === "conflict") {
    return "The destination item changed during publishing. Refresh the plan before applying again.";
  }
  // Empty messages and private diagnostics need the generic reason and the same support reference.
  if (error.hideMessage || !error.message.trim()) return BLOCKED_PUBLISH_ITEM_MESSAGE;
  return redactSecrets({ input: error.message });
}

/**
 * The shape of a plugin save hook's refusal, as this module needs it: an error that names the plugin
 * that refused. The host owns the concrete class and the check for it (injected as
 * `isPluginHookFailure`), so this package takes no dependency on the plugin host.
 */
export type PluginHookFailure = Error & { readonly pluginId: string };

/**
 * Names the item a plugin save hook refused when it aborts a row-by-row run, so the caller can say
 * that the items before it stay saved. `isPluginHookFailure` says whether `error` is a plugin hook
 * refusal and `attachRefusedItem` rebuilds that refusal carrying the item (the host's own error
 * class holds `refusedItemRef`). Any other error, or a failure outside a row, is returned unchanged.
 * @complexity O(1).
 */
export function withRefusedItem(
  { error, itemKey, isPluginHookFailure, attachRefusedItem }: {
    error: unknown;
    itemKey: string | null;
    isPluginHookFailure: (error: unknown) => error is PluginHookFailure;
    attachRefusedItem: (failure: PluginHookFailure, refusedItemRef: string) => Error;
  },
  _optional = {}
): unknown {
  if (!isPluginHookFailure(error) || itemKey === null) return error;
  return attachRefusedItem(error, itemKey);
}

export type ApplyRowResult = { row: PublishContentOutcomeRow; changeSetId: string | null; retiredChangeSetId: string | null };

/** The row with its outcome downgraded: nothing was written, so no change set id. */
export function downgradedRow(
  { row, outcome, reason }: { row: PublishContentOutcomeRow; outcome: "conflict" | "blocked"; reason: string },
  _optional = {}
): ApplyRowResult {
  return { row: { ...row, outcome, writes: false, reason }, changeSetId: null, retiredChangeSetId: null };
}

/** The downgrade a failure from `handler.apply()` calls for, or the failure itself rethrown. */
export function downgradeOrRethrow(
  { error, row, handler }: { error: unknown; row: PublishContentOutcomeRow; handler: PublishContentHandler },
  optional: { reporter?: Pick<ErrorReporter, "record"> | undefined } = {},
): ApplyRowResult {
  const downgrade = classifyApplyRowFailure({ error, handler }, optional);
  if (!downgrade) throw error; // genuine failure — the caller's own try/catch persists a `failed` run row and rethrows.
  return downgradedRow({ row, outcome: downgrade.outcome, reason: downgrade.reason });
}
