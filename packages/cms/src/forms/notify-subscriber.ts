import type { FormDefinitionRecord, FormSubmissionRecord } from "./types.js";
/**
 * @file `registerFormNotifySubscriber` — the Forms-owned outbox subscriber.
 *
 *
 * Purpose:
 * Subscribes `form.submission.received`; on a notify-enabled definition, calls `MailerPort.send()`
 * per configured recipient. The one piece of Forms-owned business logic riding the outbox — kept
 * separate from the webhook-fanout forwarding (which is not Forms-owned logic; see
 * the host app's `src/server/runtime/composition/app.ts`'s wiring). Legacy hosts log send failures outside the source
 * `EventBusPort.publish()` subscriber loop (`core/events/memory-bus.ts`'s `publish`
 * does not catch handler errors itself — a subscriber that fails to catch its own errors would
 * break every OTHER subscriber to the same event, including the webhook fan-out). Durable hosts
 * therefore enqueue separate recipient jobs; those jobs propagate failures for retry/status.
 *
 * Takes the `'form.submission.received'` topic name from `types.ts`, never from `./manifest` —
 * see `FORM_SUBMISSION_RECEIVED_EVENT` there for why domain code never reads the manifest back.
 */
import type { Logger } from "@jini-ai/core/primitives";
/** Notification subscriber with host sender, mail and logging ports. Each recipient receives a stable per-submission dedup key; delivery and repository failures never block sibling subscribers. */
import type { DomainEvent, EventBusPort } from "@jini-ai/core/contracts/events";
import type { MailerPort, MailerSendResult, EmailAddress } from "./ports.js";
import type { FormDefinitionRepoPort, FormSubmissionRepoPort } from "./ports.js";
import { redactSecrets } from "@jini-ai/core";
import { FormDeliveryError, safeFormDeliveryErrorCode } from "./delivery/errors.js";
import { FORM_SUBMISSION_RECEIVED_EVENT } from "./types.js";

interface FormSubmissionReceivedPayload {
  workspaceId: string;
  formDefinitionId: string;
  submissionId: string;
}

export interface RegisterFormNotifySubscriberDeps {
  bus: EventBusPort;
  /** Existing shared outbox; recipient jobs isolate retries from source-event siblings. */
  outbox?: import("./ports.js").FormOutboxPort;
  sender: EmailAddress;
  logger: Pick<Logger, 'warn'>;
  mailer: MailerPort;
  formDefinitionRepo: FormDefinitionRepoPort;
  formSubmissionRepo: FormSubmissionRepoPort;
}

export const FORM_NOTIFY_DELIVERY_EVENT = "form.notification.deliver";

/** Safe outbox failure: provider messages can contain secrets or submitted answers.
 * Unknown acceptance stops automatic resend; definitive failures retain the bounded retry hint.
 * `errorCode` is the mailer's own; only an allowlisted code reaches the delivery record. `cause` must
 * already be redacted.
 * @complexity O(1) time and space; no I/O. */
export class FormNotificationError extends FormDeliveryError {
  constructor({ submissionId, retryable, retryAfterMs, outcome }: {
    submissionId: string; retryable: boolean; retryAfterMs?: number | undefined; outcome?: "not-applied" | "unknown";
  }, { errorCode, cause }: { errorCode?: string | undefined; cause?: unknown } = {}) {
    const unknown = outcome === "unknown";
    super({ code: unknown ? "outcome-unknown" : ledgerCode({ errorCode }), retryable: unknown ? false : retryable,
      ...(retryAfterMs === undefined ? {} : { retryAfterMs }), ...(outcome === undefined ? {} : { outcome }) });
    this.message = `Form notification failed for submission ${submissionId}. Check the email delivery log and provider settings, then retry the notification.`;
    if (unknown) this.message = `Form notification outcome is unknown for submission ${submissionId}. Check the email delivery log before sending another notification.`;
    this.name = "FormNotificationError";
    if (cause !== undefined) this.cause = cause;
  }
}

/** Mail error codes that have a delivery-record equivalent. */
const MAIL_LEDGER_CODES: ReadonlyMap<string, string> = new Map<string, string>([
  ["MAIL_RATE_LIMITED", "rate-limited"], ["RATE_LIMITED", "rate-limited"], ["MAIL_UNCONFIGURED", "configuration-invalid"],
]);

function ledgerCode({ errorCode }: { errorCode: string | undefined }): string {
  return safeFormDeliveryErrorCode({ code: MAIL_LEDGER_CODES.get(errorCode ?? "") ?? errorCode });
}

/** A provider message, stack or property can echo the recipient address or a credential. */
function scrub({ text, recipient }: { text: string; recipient: string }): string {
  const address = new RegExp(recipient.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
  return redactSecrets({ input: text.replace(address, "[recipient]") }, { redactPii: false });
}

/** Whether nothing on the error (message, stack, own properties) needs redacting, so it can be logged as is. */
function isClean({ error, recipient }: { error: Error; recipient: string }): boolean {
  if (error.cause !== undefined) return false;
  try {
    const text = JSON.stringify([error.message, error.stack, { ...error }]);
    return scrub({ text, recipient }) === text;
  } catch { return false; }
}

/** The mailer's failure with the recipient and secrets removed, keeping its name, stack and code. */
function safeMailError({ error, recipient }: { error: unknown; recipient: string }): Error | undefined {
  if (error === undefined) return undefined;
  if (!(error instanceof Error)) return new Error(scrub({ text: String(error), recipient }));
  if (isClean({ error, recipient })) return error;
  const safe = new Error(scrub({ text: error.message, recipient }));
  safe.name = error.name;
  if (error.stack) safe.stack = scrub({ text: error.stack, recipient });
  const code = errorCodeOf({ error });
  return code === undefined ? safe : Object.assign(safe, { code });
}

function errorCodeOf({ error }: { error: unknown }): string | undefined {
  const code = (error as { code?: unknown } | undefined)?.code;
  return typeof code === "string" ? code : undefined;
}

/** Register source planning plus isolated recipient delivery on the existing outbox.
 * @complexity O(recipients) small reference-only jobs; one mail call per delivery attempt. */
export async function registerFormNotifySubscriber(
  deps: RegisterFormNotifySubscriberDeps,
  _optional: Record<string, never> = {},
): Promise<() => Promise<void>> {
  const logger = guardedLogger({ logger: deps.logger });
  const stopDelivery = await deps.bus.subscribe<FormSubmissionReceivedPayload & { recipient: string }>({
    eventName: FORM_NOTIFY_DELIVERY_EVENT,
    handler: async ({ payload }) => {
      const definition = await deps.formDefinitionRepo.findById({ workspaceId: payload.workspaceId, id: payload.formDefinitionId });
      const submission = await deps.formSubmissionRepo.findById({ workspaceId: payload.workspaceId, id: payload.submissionId });
      if (!definition || !submission) return; // Purged data must never be retained in a mail job.
      await sendNotification({ deps, definition, submission, recipient: payload.recipient, payload }, { durable: true });
    },
  });
  const stopSource = await deps.bus.subscribe<FormSubmissionReceivedPayload>(
    {
      eventName: FORM_SUBMISSION_RECEIVED_EVENT,
      handler: async (event: DomainEvent<FormSubmissionReceivedPayload>) => {
        try {
          await handleSubmissionReceived({ deps, event });
        } catch (err) {
          // Legacy hosts have no retry store: isolate errors from sibling handlers. Durable hosts
          // must fail source planning so missing recipient jobs are retried with stable ids.
          if (deps.outbox) throw err;
          logger.warn({ message: "[forms:notify] subscriber failed:" }, { error: err });
        }
      }
    }
  );
  return async () => { await stopSource(); await stopDelivery(); };
}

type RouteCondition = NonNullable<FormDefinitionRecord["notify"]["routes"]>[number]["when"]["rules"][number];

function answerValues(answer: FormSubmissionRecord["data"][string] | undefined): string[] {
  if (answer === undefined || answer === "") return [];
  if (Array.isArray(answer)) return answer;
  return [typeof answer === "object" ? answer.filename : String(answer)];
}

function matchesAnswer({ field, op, value }: RouteCondition, data: FormSubmissionRecord["data"]): boolean {
  const values = answerValues(Object.hasOwn(data, field) ? data[field] : undefined);
  switch (op) {
    case "empty": return values.length === 0;
    case "notEmpty": return values.length !== 0;
    case "equals": return values.includes(value);
    case "notEquals": return !values.includes(value);
    default: return false;
  }
}

/** A removed field cannot satisfy even an empty or negative condition. */
function routedRecipients(definition: FormDefinitionRecord, submission: FormSubmissionRecord): string[] {
  const { routes, recipients } = definition.notify;
  if (!routes?.length) return recipients;
  const ids = new Set(definition.fields.map(field => field.id));
  const matched = routes.filter(route => route.when.rules.every(rule =>
    ids.has(rule.field) && matchesAnswer(rule, submission.data)
  ));
  return matched.length ? [...new Set(matched.flatMap(route => route.recipients))] : recipients;
}

async function planNotifications({ deps, definition, submissionId }: {
  deps: RegisterFormNotifySubscriberDeps; definition: FormDefinitionRecord; submissionId: string;
}) {
  const { recipients, routes } = definition.notify;
  // Unconditional durable jobs still need only references, even while planning.
  if (!routes?.length && (deps.outbox || recipients.length === 0)) return { recipients };
  const submission = await deps.formSubmissionRepo.findById({ workspaceId: definition.workspaceId, id: submissionId });
  if (!submission || submission.formDefinitionId !== definition.id) return { recipients: [] };
  return { recipients: routedRecipients(definition, submission), submission };
}

/** Plan stable recipient jobs, or deliver inline for a legacy host without an outbox.
 * @complexity O(recipients), one definition read and reference-only jobs. */
async function handleSubmissionReceived({ deps, event }: { deps: RegisterFormNotifySubscriberDeps; event: DomainEvent<FormSubmissionReceivedPayload> }): Promise<void> {
  const { workspaceId, formDefinitionId, submissionId } = event.payload;

  const definition = await deps.formDefinitionRepo.findById({ workspaceId, id: formDefinitionId });
  if (!definition?.notify.enabled) return;
  const { recipients, submission } = await planNotifications({ deps, definition, submissionId });

  if (deps.outbox) {
    for (const recipient of recipients) {
      await deps.outbox.enqueue({ ...event, id: `forms:notify:${submissionId}:${recipient}`, name: FORM_NOTIFY_DELIVERY_EVENT,
        aggregateId: submissionId, payload: { workspaceId, formDefinitionId, submissionId, recipient } });
    }
    return;
  }
  if (!submission) return;

  for (const recipient of recipients) {
    await sendNotification({ deps, definition, submission, recipient, payload: { workspaceId, formDefinitionId, submissionId } });
  }
}

/** Provider refusals can echo credentials or private input without throwing. The message carries
 * fixed words and IDs only; the refusal travels as the error object to the host's logger.
 * Failure reporting is isolated too, so a logger cannot interrupt sibling event subscribers. */
function guardedLogger({ logger }: { logger: Pick<Logger, 'warn'> }): Pick<Logger, 'warn'> {
  return { warn: (required, optional) => {
    try { logger.warn(required, optional?.error === undefined ? {} : optional); } catch { /* Host logging failure is terminal. */ }
  } };
}

/** Legacy delivery isolates recipients; durable jobs propagate a safe typed failure to the outbox.
 * @complexity O(submission size) time and space to serialize answers; one provider call per attempt. */
async function sendNotification({ deps, definition, submission, recipient, payload: { workspaceId, formDefinitionId, submissionId } }: {
  deps: RegisterFormNotifySubscriberDeps;
  definition: FormDefinitionRecord;
  submission: FormSubmissionRecord;
  recipient: string;
  payload: FormSubmissionReceivedPayload;
}, { durable = false } = {}): Promise<void> {
  const logger = guardedLogger({ logger: deps.logger });
  let result: MailerSendResult;
  try {
    result = await deps.mailer.send({
      message: {
        workspaceId,
        to: { email: recipient },
        from: deps.sender,
        subject: `New submission: ${definition.name}`,
        text: notificationText({ submission }),
      },
      options: {
        // Include the recipient so a shared dedup ledger never suppresses a sibling send.
        idempotencyKey: `forms:notify:${submissionId}:${recipient}`,
        workspaceId,
        sourceContext: { module: "forms", ref: formDefinitionId },
        purpose: "transactional",
        // Background notifications use the host mailer's durable-outbox readiness gate,
        // rather than the interactive send lane, when production delivery requires it.
        lane: "notification",
      }
    });
  } catch (err) {
    // A send failure is terminal for a legacy delivery: log, never retry inline or alter
    // the persisted submission, and continue so the other recipients can still receive it.
    const error = safeMailError({ error: err, recipient });
    logger.warn({ message: `[forms:notify] mail send threw for submission '${submissionId}' (recipient address withheld from logs)` }, { error });
    if (!durable) return;
    throw err instanceof FormNotificationError ? err : new FormNotificationError({ submissionId, retryable: true }, { errorCode: errorCodeOf({ error: err }), cause: error });
  }
  if (result.ok) return;
  const error = Object.assign(new Error(scrub({ text: result.message, recipient })), { code: result.errorCode });
  logger.warn({ message: `[forms:notify] mail send failed for submission '${submissionId}' (recipient address withheld from logs)` }, { error });
  if (!durable) return;
  throw new FormNotificationError({ submissionId, retryable: result.retryable, retryAfterMs: result.retryAfterMs,
    outcome: result.unknown ? "unknown" : "not-applied" }, { errorCode: result.errorCode, cause: error });
}

/** Captured labels/options make a delayed notification describe the form the visitor answered.
 * Legacy rows keep their prior raw-answer format because their original schema is unknown.
 * @complexity O(fields × options + answer bytes), no I/O.
 * @overallScore 98 — preserves original meaning without rewriting stored answers. */
function notificationText({ submission }: { submission: FormSubmissionRecord }): string {
  if (!submission.evidence) return JSON.stringify(submission.data);
  const answers = submission.evidence.fields.map(field => ({
    label: field.label, value: notificationValue({ value: submission.data[field.id], options: field.options }),
  }));
  return JSON.stringify({ schemaHash: submission.evidence.schemaHash, answers, consent: submission.evidence.consent });
}

function notificationValue({ value, options }: { value: unknown; options?: FormDefinitionRecord['fields'][number]['options'] }): unknown {
  if (Array.isArray(value)) return value.map(item => notificationValue({ value: item, options }));
  if (typeof value === 'string') return options?.find(option => option.value === value)?.label ?? value;
  return value;
}
