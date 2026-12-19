import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { ClientFacingError } from "@jini-ai/core/contracts/server";
import { TokenAlreadyRedeemedError, TokenExpiredError } from "@jini-ai/core/gated-mutations";

import { RestorePointUnavailableError } from "../../../publish/content/execute-import.js";
import { PublishContentBundleNotFoundError } from "../../../publish/content/gated-hooks.js";
import { clientFacingRefusalBody } from "../../../core/client-facing-refusal.js";

/** The status and JSON body an import route sends for a thrown error. */
export interface ImportErrorResponse {
  status: number;
  body: { error: string; code: string; pluginId?: string; errorId?: string };
}

/**
 * The host's own classes behind the import refusals, injected because the gateway and plugin host are not the engine's.
 * `isStalePlan` is a plain boolean: a type predicate cannot name a destructured member, so the stale arm reads the
 * message only when the confirmed error is an `Error`.
 */
export interface ImportErrorHost {
  readForbiddenReason: (required: { error: unknown }) => { message: string; reasonCode: string } | undefined;
  isStalePlan: (required: { error: unknown }) => boolean;
  /** Answers only the fixed redacted plugin shape, never the plugin's own text. */
  pluginHookBody: (required: { error: unknown }) => ImportErrorResponse["body"] | undefined;
}

/** A typed import refusal answered from its carrier, in the `{ error, code }` order these routes send. */
function typedRefusal({ status, refusal }: { status: number; refusal: ClientFacingError }): ImportErrorResponse {
  return { status, body: { ...clientFacingRefusalBody({ refusal }, { includeCode: false }), code: refusal.apiError.code } };
}

/**
 * The typed arms of an import route's error mapping; `undefined` for anything the host would answer as the redacted 500.
 * A recognised error keeps its own message and records nothing; unknown failures never render exception text (it can quote a path, SQL or a credential).
 * @complexity O(1).
 */
export function knownImportErrorResponse({ err, host }: { err: unknown; host: ImportErrorHost }, _optional: { reporter?: Pick<ErrorReporter, "record"> | undefined } = {}): ImportErrorResponse | undefined {
  const forbidden = host.readForbiddenReason({ error: err });
  if (forbidden) return typedRefusal({ status: 403, refusal: new ClientFacingError({ apiError: { code: forbidden.reasonCode, message: forbidden.message } }) });
  // The typed message of a host-confirmed error; an unconfirmed value never renders.
  // A non-Error value matched by the host still answers with empty text.
  if (host.isStalePlan({ error: err })) {
    return typedRefusal({ status: 409, refusal: new ClientFacingError({ apiError: { code: "PLAN_STALE", message: err instanceof Error ? err.message : "" } }) });
  }
  if (err instanceof TokenExpiredError) return typedRefusal({ status: 409, refusal: new ClientFacingError({ apiError: { code: "TOKEN_EXPIRED", message: err.message } }) });
  if (err instanceof TokenAlreadyRedeemedError) return typedRefusal({ status: 409, refusal: new ClientFacingError({ apiError: { code: "TOKEN_ALREADY_REDEEMED", message: err.message } }) });
  if (err instanceof RestorePointUnavailableError) return typedRefusal({ status: 409, refusal: new ClientFacingError({ apiError: { code: "RESTORE_POINT_UNAVAILABLE", message: err.message } }) });
  if (err instanceof PublishContentBundleNotFoundError) return typedRefusal({ status: 404, refusal: new ClientFacingError({ apiError: { code: "BUNDLE_NOT_FOUND", message: err.message } }) });
  // Same envelope as the posts routes' plugin-hook failure, so a client tells a plugin's refusal apart from
  // any other internal error — and the same fixed text, never the plugin's own.
  const plugin = host.pluginHookBody({ error: err });
  return plugin ? { status: 500, body: plugin } : undefined;
}
