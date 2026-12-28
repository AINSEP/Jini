import { createConsoleLogger } from '@jini-ai/core/primitives';
import type { MailerPort } from "@jini-ai/core/contracts/mail";
import { FormDeliveryError } from "./errors.js";
import type { FormDeliverySubmissionReader, FrozenFormEmailJob } from "./types.js";

const logger = createConsoleLogger({ prefix: '[jini:form-email]' });

export const FORM_EMAIL_CAPABILITY = "form-email";

export interface FormEmailDeliveryDeps {
  /** Production hosts bind their purpose-gated mailer here. */
  readonly mailer: Pick<MailerPort, "send">;
  readonly readSubmission: FormDeliverySubmissionReader;
}

/** Send the frozen message with the same ledger key on each attempt. */
export async function deliverFrozenFormEmail({ deps, workspaceId, job }: {
  deps: FormEmailDeliveryDeps; workspaceId: string; job: FrozenFormEmailJob;
}, _optional: Record<string, never> = {}): Promise<void> {
  // Purge clears the frozen message; a missing source also stops older in-flight jobs.
  if (!job.message) return;
  const source = await deps.readSubmission({ workspaceId, ...job.submissionRef });
  if (source?.id !== job.submissionRef.submissionId) return;
  let result;
  try {
    result = await deps.mailer.send({
      message: { ...job.message, workspaceId },
      idempotencyKey: job.idempotencyKey, workspaceId,
      sourceContext: { module: FORM_EMAIL_CAPABILITY, ref: job.submissionRef.formId },
    }, { purpose: "transactional", lane: "notification" });
  } catch (error) {
    // A thrown adapter may have submitted the message. Fail safely without copying its error.
    logger.warn({ message: 'A form email transport failed with an unknown outcome.' }, { error });
    throw new FormDeliveryError({ code: "outcome-unknown", retryable: false, outcome: "unknown" });
  }
  if (!result.ok) throw asDeliveryError(result);
}

function asDeliveryError(result: Extract<Awaited<ReturnType<MailerPort["send"]>>, { ok: false }>): FormDeliveryError {
  // Unknown provider acceptance is never retried automatically.
  if (result.unknown) return new FormDeliveryError({ code: "outcome-unknown", retryable: false, outcome: "unknown" });
  return new FormDeliveryError({
    code: result.errorCode === "MAIL_RATE_LIMITED" ? "rate-limited" : "delivery-failed",
    retryable: result.retryable, outcome: "not-applied",
    ...(result.retryAfterMs === undefined ? {} : { retryAfterMs: result.retryAfterMs }),
  });
}
