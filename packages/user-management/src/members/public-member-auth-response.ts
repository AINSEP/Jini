import { recordFailureCopy, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import { ClientFacingError } from "@jini-ai/core/contracts/server";
import { clientFacingRefusalBody } from "../core/client-facing-refusal.js";
import { MemberAuthError, MemberReauthenticationRequiredError, MemberSignInUnavailableError, MemberValidationError } from "./types.js";

export function memberCookieExpiry({ expiresAtIso, nowMs }: { expiresAtIso: string; nowMs: () => number }, _optional: Record<string, never> = {}): { expires: Date; maxAge: number } {
  const maxAge = Math.max(0, new Date(expiresAtIso).getTime() - nowMs());
  return { expires: new Date(nowMs() + maxAge), maxAge: Math.floor(maxAge / 1000) };
}

/** Credential failures share one body across password, link, code and reset; no exception text leaks.
 * @returns The refusal (status + flat body), or `undefined` for an unexpected error (the 500).
 */
export function memberAuthRefusal({ error }: { error: unknown }, options: { reset?: boolean; reporter?: Pick<ErrorReporter, "record"> } = {}): { status: number; body: { error: string; code?: string } } | undefined {
  if (error instanceof MemberReauthenticationRequiredError) {
    return { status: 401, body: { error: "sign in again to set a password", code: "REAUTHENTICATION_REQUIRED" } };
  }
  if (error instanceof MemberAuthError) return { status: 401, body: { error: "invalid credentials", code: "INVALID_CREDENTIALS" } };
  if (options.reset && error instanceof MemberValidationError) return memberValidationRefusal({ error });
  return undefined;
}

/** `respondToSignInError`'s known answers: credential 401, site-wide setup 503, validation 400.
 * @returns The refusal (status + flat body), or `undefined` for an unexpected error (the 500).
 */
export function memberSignInRefusal({ error, isSenderNotConfigured, senderNotConfiguredMessage }: { error: unknown; isSenderNotConfigured: (required: { error: unknown }) => boolean; senderNotConfiguredMessage: string }, { reporter }: { reporter?: Pick<ErrorReporter, "record"> } = {}): { status: number; body: { error: string; code?: string } } | undefined {
  if (error instanceof MemberAuthError) return memberAuthRefusal({ error });
  if (error instanceof MemberSignInUnavailableError) {
    return { status: 503, body: { error: recordFailureCopy({ error, step: "Send member sign-in link", operation: "member.sign-in", message: "The site could not send the sign-in link. Ask the site owner to check mail settings." }, { reporter }), code: "MEMBER_SIGN_IN_UNAVAILABLE" } };
  }
  if (isSenderNotConfigured({ error })) {
    return { status: 503, body: { error: senderNotConfiguredMessage, code: "MEMBER_SIGN_IN_UNAVAILABLE" } };
  }
  if (error instanceof MemberValidationError) return memberValidationRefusal({ error });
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

/** A member validation refusal: 400 with the error's own caller-safe text and, as always, no code. O(1). */
function memberValidationRefusal({ error }: { error: MemberValidationError }): { status: number; body: { error: string; code?: string } } {
  const refusal = new ClientFacingError({ apiError: { code: "MEMBER_VALIDATION", message: error.message } });
  return { status: 400, body: clientFacingRefusalBody({ refusal }, { includeCode: false }) };
}
