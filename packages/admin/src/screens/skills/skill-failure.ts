import { readAdminErrorBody } from "../../core/transport/error-body.js";
import { formatUserFacingError, type UserFacingError, type UserFacingErrorOptions } from "@jini-ai/core";

import { type Translate } from '@jini-ai/core/text';
import { SkillUploadFailure } from "../../core/skill-upload-failure.js";

/** The host's transport error class, read only for the server incident ID its JSON body may carry. */
type SkillFailureApiError = abstract new (...args: never[]) => Error & { readonly body?: Readonly<Record<string, unknown>> | undefined };
/** Format Skills failures at the admin disclosure boundary, preserving the server incident ID.
 * @param input Original failure, operation fallback and the current feature translator, plus the host's
 *   transport error class, its error describer and its product redaction options (bound by the host).
 * @returns Redacted, bounded details; no transport or clipboard effects.
 * @complexity O(diagnostic characters) time/space; output is capped by the shared formatter.
 * @example skillFailure({ error, message: "Could not load skills.", t });
 */
export function skillFailure(
  { error, message, t, time, ApiError, describeApiError, redactionOptions }: {
    error: unknown; message: string; t: Translate; ApiError: SkillFailureApiError;
    describeApiError: (required: { e: unknown; fallback: string }) => string; redactionOptions: UserFacingErrorOptions;
    /** ISO time the error was caught. This runs while rendering, so it never reads a clock itself. */
    time?: string | undefined;
  },
  _options = {},
): UserFacingError {
  // Trust the producer's bounded key, never a browser Error.message that happens to match it.
  const key = error instanceof SkillUploadFailure ? error.messageKey : describeApiError({ e: error, fallback: message });
  const errorId = error instanceof ApiError ? readAdminErrorBody(error.body).errorId : undefined;
  return formatUserFacingError({ message: t(key),
    action: t("Reload skills before trying the change again."), step: "skills", cause: error },
  { ...redactionOptions,
    ...(time === undefined ? {} : { time }),
    ...(errorId === undefined ? {} : { errorId }) });
}
