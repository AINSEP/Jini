import { callerSafeErrorMessage } from "@jini-ai/core/model-facing-tool-errors";
import { markRouteErrorAnswer } from "@jini-ai/core/contracts/server";
import { recordFailureOutcome, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import { MemberAuthError, MemberReauthenticationRequiredError, MemberSignInUnavailableError, MemberValidationError } from "./types.js";

export function memberCookieExpiry({ expiresAtIso, nowMs }: { expiresAtIso: string; nowMs: () => number }, _optional: Record<string, never> = {}): { expires: Date; maxAge: number } {
  const maxAge = Math.max(0, new Date(expiresAtIso).getTime() - nowMs());
  return { expires: new Date(nowMs() + maxAge), maxAge: Math.floor(maxAge / 1000) };
}

function validationMessage({ error }: { error: MemberValidationError }): string {
  return callerSafeErrorMessage({ err: error, rules: [{ error: MemberValidationError }], fallback: "Check your sign-in details." });
}

/** Credential failures share one body across password, link, code and reset; no exception text leaks.
 * @returns The refusal (status + flat body), or `undefined` for an unexpected error (the 500).
 */
export function memberAuthRefusal({ error }: { error: unknown }, options: { reset?: boolean; reporter?: Pick<ErrorReporter, "record"> } = {}): { status: number; body: { error: string; code?: string } } | undefined {
  if (error instanceof MemberReauthenticationRequiredError) {
    return { status: 401, body: { error: "sign in again to set a password", code: "REAUTHENTICATION_REQUIRED" } };
  }
  if (error instanceof MemberAuthError) return { status: 401, body: { error: "invalid credentials", code: "INVALID_CREDENTIALS" } };
  if (options.reset && error instanceof MemberValidationError) return { status: 400, body: { error: validationMessage({ error }) } };
  return undefined;
}

/** `respondToSignInError`'s known answers: credential 401, site-wide setup 503, validation 400.
 * @returns The refusal (status + flat body), or `undefined` for an unexpected error (the 500).
 * The sender setup message must be caller-safe, with no filesystem paths, SQL, secrets or hostnames.
 */
export function memberSignInRefusal({ error, isSenderNotConfigured, senderNotConfiguredMessage }: { error: unknown; isSenderNotConfigured: (required: { error: unknown }) => boolean; senderNotConfiguredMessage: string }, { reporter }: { reporter?: Pick<ErrorReporter, "record"> } = {}): { status: number; body: { error: string; code?: string } } | undefined {
  if (error instanceof MemberAuthError) return memberAuthRefusal({ error });
  const message = error instanceof MemberSignInUnavailableError ? error.message
    : isSenderNotConfigured({ error }) ? senderNotConfiguredMessage : undefined;
  if (message !== undefined) {
    const code = "MEMBER_SIGN_IN_UNAVAILABLE";
    const failure = recordFailureOutcome({ error, step: "Send member sign-in link", operation: "member.sign-in", message, code }, { reporter });
    return markRouteErrorAnswer({ answer: { status: 503, body: { error: failure.copy, code } }, failure });
  }
  if (error instanceof MemberValidationError) return { status: 400, body: { error: validationMessage({ error }) } };
  return undefined;
}

/** Write `memberAuthRefusal`'s answer, or report the failure and answer the redacted 500. */
export function sendMemberAuthError({ error, deps }: { error: unknown; deps: {
  refusal: (required: { error: unknown }, options: { reset?: boolean }) => { status: number; body: { error: string; code?: string } } | undefined;
  report: (required: { error: unknown; operation: string }) => { errorId: string };
  json: (body: unknown, status: number) => void;
  copy: { operation: string; visitorError: string };
} }, options: { reset?: boolean } = {}): void {
  const refusal = deps.refusal({ error }, options);
  if (refusal) { deps.json(refusal.body, refusal.status); return; }
  const { errorId } = deps.report({ error, operation: deps.copy.operation });
  deps.json({ error: deps.copy.visitorError, errorId }, 500);
}
