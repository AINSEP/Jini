import { recordMonitoringSymptom, type MonitoringSymptomCounter } from "@jini-ai/core/contracts/observability-module";
import { orFallback } from "@jini-ai/core/errors/idioms";
import type { DigestCryptoPort } from "@jini-ai/core/records";
import { assertCurrentFormSchema } from "./stale-form.js";
import { FORM_SCHEMA_HASH_FIELD } from "./portable-validation.js";
import { captureSubmissionEvidence } from "./submission-evidence.js";
/**
 * @file `submit-service.ts` — the sole public submission write path.
 *
 *
 * Purpose:
 * `submitForm` deliberately bypasses `executeCommand` (no actor/permission fits an anonymous
 * visitor — ADR-PIPE-010 Pattern Evaluation); mirrors `routes/site/analytics-ingest.ts`'s
 * `ingestHit` shape. Order: resolve slug -> honeypot check -> validate -> rate-limit -> persist ->
 * enqueue `form.submission.received` -> return, WITHOUT awaiting outbox drainage.
 *
 * CRITICAL (INV-05/REQ-16/AC-24, tasks.md T023): the package kicks off the bound dispatcher without
 * awaiting it. An inline route drain may await delivery when its subscribers are cheap; that is
 * directly unacceptable here, where a subscriber calls `MailerPort.send()`. Copying that pattern
 * verbatim would silently reintroduce the exact response-blocking bug REQ-16/INV-05 forbid.
 * Do not await the dispatcher at the submission boundary — see T023/T049 for the standing
 * Code Review gate on this exact line.
 *
 * Double submit (2026-10-05): a double-clicked Send posts the same form twice and the rendered form
 * ships no script, so the dedupe is server-side — see `submission-attempts.ts` for the attempt token,
 * why tokenless callers remain independent and why it lives in process memory. Ids are random; the submission row
 * and its event are written in one transaction, so a failed enqueue leaves nothing a retry could
 * mistake for a finished submission.
 */
import type { SubmitFormInput } from "./types.js";
import type { HtmlFormDefinitionRecord } from "./fields-json.js";
export type { SubmitFormInput } from "./types.js";
import type { Logger } from "@jini-ai/core/primitives";
import { nowIso as kernelNowIso } from "@jini-ai/core/primitives";
/** Anonymous submission path: active lookup, honeypot, validation, rate check, persistence + event enqueue in one host transaction, then background dispatch. */
import { buildFormsRateLimitKey } from "./rate-limit-key.js";
import type { RateLimiterPort, FormOutboxPort, OutboxDispatcherPort, SubmissionTransactionPort } from "./ports.js";
import type { Clock, IdGenerator } from "@jini-ai/core/primitives";
import {
  FormDefinitionNotFoundError,
  FormRateLimitExceededError,
  FormSubmissionValidationError,
  FormSubmissionTooFastError,
  FormAttachmentSpaceError,
} from "./errors.js";
import { HONEYPOT_KEY, isHoneypotTripped, validateSubmissionPayload, type SubmissionValidationResult } from "./forms.js";
import type { FormDefinitionRepoPort, FormSubmissionRepoPort } from "./ports.js";
import type { FormDefinitionViewPort } from "./ports.js";
import { assertSubmissionEmails } from "./submission-email-validation.js";
import { DUPLICATE_ATTEMPT, FORM_ATTEMPT_FIELD, MIN_FORM_SUBMISSION_AGE_MS, type SubmissionAttempts } from "./submission-attempts.js";
import { FORM_SUBMISSION_RECEIVED_EVENT, type FormDefinitionRecord, type FormSubmissionRecord, type FormFileStoragePort, type FormFileInput } from "./types.js";
import { type FormFileReference } from "@jini-ai/core/contracts/forms";

export interface SubmitFormDeps {
  monitoring?: MonitoringSymptomCounter;
  definitionRepo: FormDefinitionRepoPort;
  submissionRepo: FormSubmissionRepoPort;
  outbox: FormOutboxPort;
  dispatcher: OutboxDispatcherPort;
  logger: Pick<Logger, 'warn'>;
  clock: Clock;
  idGen: IdGenerator;
  /** Host WebCrypto port for the schema digest and submission evidence. */
  crypto: DigestCryptoPort;
  rateLimiter: RateLimiterPort;
  /** Anonymous uploads go through the host media owner only after validation/rate/dedupe. */
  files?: FormFileStoragePort;
  /** Local upload disk only; undefined skips admission for remote stores. */
  readUploadFreeBytes?: (required: Record<string, never>, optional?: Record<string, never>) => Promise<number | undefined>;
  uploadSpaceMessage?: string;
  /** Omitted: the two writes run back to back with no rollback between them. */
  transaction?: SubmissionTransactionPort;
}

export interface SubmitFormRequired {
  deps: SubmitFormDeps;
  input: SubmitFormInput;
}

// Anonymous visitors have no actor/permission for an administrative command gateway; this public
// path instead owns validation, throttling and durable submission/event persistence directly.
/**
 * Binds the host's outbox delivery to Jini's anonymous submission service. The package awaits the
 * object-shaped limiter check and queues delivery without awaiting notifications.
 *
 * A repeat of an attempt accepted within the window (same usable explicit token) is answered
 * exactly like the original — `accepted` — with no row, no event and
 * no notification. It still passes the slug, honeypot, validation and rate checks first (and so
 * consumes a rate-limit slot, as any request does): the attempt is claimed only where the package
 * opens its persistence transaction, and a copy that must wait for the first copy waits there,
 * outside any database transaction. The `_attempt` field is removed from the body before
 * validation; it is never stored.
 * Known live-issued tokens are additionally checked after rate admission and before claims or
 * uploads. A retryable timing error leaves no durable effects; unavailable evidence skips timing.
 * @returns Accepted for a valid submission, a duplicate, or a honeypot discard; package errors propagate.
 * @complexity O(f + k) package validation plus O(b log b) attempt hashing; fixed-count persistence
 * effects, background dispatch.
 * @example await submitForm({ deps, input: { workspaceId, slug, body, sourceIp } });
 */
export async function submitForm(required: SubmitFormRequired, optional: SubmitFormOptional = {}): Promise<{ status: "accepted" }> {
  const { deps } = required;
  const { input: pageInput, attemptToken } = splitAttemptToken({ input: required.input }, optional);
  const { definition, originalDefinition } = await resolveActiveDefinition({ deps, input: pageInput }, optional);
  const body = { ...pageInput.body };
  delete body[FORM_SCHEMA_HASH_FIELD];
  const input = { ...pageInput, body };

  // Discard before validation, rate limiting or writes; a bot sees the same accepted response
  // without consuming capacity or creating a submission/event.
  if (isHoneypotTripped({ hp: input.body[HONEYPOT_KEY] })) {
    return { status: "accepted" };
  }

  await assertCurrentFormSchema({ original: originalDefinition, definition, body: pageInput.body, crypto: deps.crypto });
  if (optional.validateEmails) assertSubmissionEmails({ definition, body: input.body });
  const validation = assertValidSubmission({ deps, definition, body: input.body });
  assertSubmissionTiming({ deps, input, attemptToken }, optional);
  await assertWithinRateLimit({ deps, input, definition });

  const records = await buildSubmissionRecords({ deps, input, definition: originalDefinition, data: validation.data });
  const persist = () => persistSubmission({ deps, input, ...records, files: validation.files ?? {} });
  if (optional.attempts && typeof attemptToken === "string" && attemptToken.trim().length > 0) {
    // The attempt is claimed only where persistence begins, after validation and rate limiting.
    // A copy waits outside the database transaction; failed first copies free the claim for retry.
    const outcome = await optional.attempts.once({
      key: optional.attempts.key({ input, attemptToken }),
      nowMs: () => deps.clock.nowMs(),
      submit: persist,
    });
    if (outcome === DUPLICATE_ATTEMPT) return { status: "accepted" };
  } else {
    await persist();
  }

  dispatchInBackground({ deps }, optional);
  return { status: "accepted" };
}

type AcceptedSubmission = Extract<SubmissionValidationResult, { valid: true }>;

/** Known live issuance is a conservative filter, not proof of humanity. Missing timing evidence
 * leaves API/static/cached callers compatible; refusal creates no claim or persistence effects.
 * @throws FormSubmissionTooFastError for a matching server age below one second.
 * @complexity O(1). */
function assertSubmissionTiming(
  { deps, input, attemptToken }: { deps: SubmitFormDeps; input: SubmitFormInput; attemptToken: unknown },
  { attempts }: Pick<SubmitFormOptional, "attempts"> = {},
): void {
  const age = attempts?.ageMs({ workspaceId: input.workspaceId, slug: input.slug, attemptToken, nowMs: deps.clock.nowMs() });
  if (age !== undefined && age < MIN_FORM_SUBMISSION_AGE_MS) throw new FormSubmissionTooFastError({}, {});
}

// Only hosts that opted into attempt dedupe send the token; elsewhere `_attempt` stays in the
// body and is validated like any other key.
function splitAttemptToken(
  { input }: { input: SubmitFormInput },
  { attempts }: Pick<SubmitFormOptional, "attempts"> = {},
): { input: SubmitFormInput; attemptToken: unknown } {
  if (!attempts) return { input, attemptToken: undefined };
  const { [FORM_ATTEMPT_FIELD]: attemptToken, ...body } = input.body;
  return { input: { ...input, body }, attemptToken };
}

async function resolveActiveDefinition(
  { deps, input }: { deps: SubmitFormDeps; input: SubmitFormInput },
  { definitionView }: Pick<SubmitFormOptional, "definitionView"> = {},
): Promise<{ definition: FormDefinitionRecord; originalDefinition: FormDefinitionRecord }> {
  // Missing and disabled slugs are deliberately indistinguishable to public callers.
  const stored = await deps.definitionRepo.findBySlug({ workspaceId: input.workspaceId, slug: input.slug });
  const definition = stored && definitionView ? definitionView({ definition: stored, body: input.body }) : stored;
  // Collection ownership comes from storage; legacy validation views may omit provider metadata.
  if (!definition || definition.status !== "active" || !usesBuiltinCollection({ definition: stored! })) {
    throw new FormDefinitionNotFoundError({ message: `form '${input.slug}' was not found` });
  }
  // Validation views can widen code-unit limits for emoji answers; they are not the authored schema.
  return { definition, originalDefinition: stored! };
}

function usesBuiltinCollection({ definition }: { definition: FormDefinitionRecord }): boolean {
  return ((definition as HtmlFormDefinitionRecord).provider?.id ?? "builtin") === "builtin";
}

function assertValidSubmission(
  { deps, definition, body }: { deps: SubmitFormDeps; definition: FormDefinitionRecord; body: Record<string, unknown> },
  _optional: Record<string, never> = {},
): AcceptedSubmission {
  const validation = validateSubmissionPayload({ definition, body }, deps.files ? { files: deps.files } : {});
  if (!validation.valid) {
    throw new FormSubmissionValidationError({ message: "submission failed field validation", fieldErrors: validation.fieldErrors });
  }

  if (validation.files && !deps.transaction) {
    // Without rollback, a failed outbox write would leave a stored row pointing at compensated
    // files. Existing scalar-only hosts retain their legacy optional-transaction contract.
    throw new FormSubmissionValidationError({ message: "file submissions require transactional storage", fieldErrors: Object.keys(validation.files).map((field) => ({ field, reason: "file_storage_unavailable" })) });
  }
  return validation;
}

async function assertWithinRateLimit(
  { deps, input, definition }: { deps: SubmitFormDeps; input: SubmitFormInput; definition: FormDefinitionRecord },
  _optional: Record<string, never> = {},
): Promise<void> {
  // Scope by both IP and form so one client's different forms cannot cross-throttle each other.
  const rateLimitKey = buildFormsRateLimitKey({ sourceIp: input.sourceIp, formDefinitionId: definition.id });
  const rateLimitResult = await deps.rateLimiter.check({ key: rateLimitKey });
  if (!rateLimitResult.allowed) {
    throw new FormRateLimitExceededError({ message: `rate limit exceeded for form '${definition.id}'`, retryAfterSeconds: rateLimitResult.retryAfterSeconds });
  }
}

type SubmissionEvent = Parameters<FormOutboxPort["enqueue"]>[0];

async function buildSubmissionRecords(
  { deps, input, definition, data }: { deps: SubmitFormDeps; input: SubmitFormInput; definition: FormDefinitionRecord; data: AcceptedSubmission["data"] },
  _optional: Record<string, never> = {},
): Promise<{ submission: FormSubmissionRecord; event: SubmissionEvent }> {
  const now = kernelNowIso({ clock: deps.clock });
  const submissionId = deps.idGen.newId();
  const submission: FormSubmissionRecord = {
    id: submissionId,
    workspaceId: input.workspaceId,
    formDefinitionId: definition.id,
    data,
    evidence: await captureSubmissionEvidence({ definition, capturedAt: now, source: "native", crypto: deps.crypto }),
    sourceIp: input.sourceIp,
    submittedAt: now,
  };
  const event = {
    id: deps.idGen.newId(),
    name: FORM_SUBMISSION_RECEIVED_EVENT,
    occurredAt: now,
    workspaceId: input.workspaceId,
    aggregateId: submissionId,
    payload: { workspaceId: input.workspaceId, formDefinitionId: definition.id, submissionId },
  };
  return { submission, event };
}

async function persistSubmission(
  { deps, input, submission, event, files }: { deps: SubmitFormDeps; input: SubmitFormInput; submission: FormSubmissionRecord; event: SubmissionEvent; files: Record<string, FormFileInput> },
  _optional: Record<string, never> = {},
): Promise<void> {
  // Only a persisted accepted submission gets this event; honeypot discards emit nothing. Row and
  // event commit together: a failed enqueue must not leave a stored submission nobody is told about.
  const transaction: SubmissionTransactionPort = deps.transaction ?? ((work) => work());
  // Blob backends cannot participate in a SQL transaction. Store within the dedupe claim,
  // then compensate only this attempt's new media assets when any upload/row/event write fails.
  // Byte buffers never reach data_json, notifications or the outbox payload.
  const uploaded: FormFileReference[] = [];
  await assertUploadSpace({ deps, files, submission });
  try {
    for (const [fieldId, file] of Object.entries(files)) {
      const reference = await deps.files!.store({ workspaceId: input.workspaceId, submissionId: submission.id, fieldId, file });
      uploaded.push(reference);
      submission.data[fieldId] = reference;
    }
    await transaction(async () => {
      await deps.submissionRepo.create(submission);
      await deps.outbox.enqueue(event);
    });
  } catch (error) {
    recordMonitoringSymptom({ counter: deps.monitoring, symptom: "form.submit.failed" });
    await discardUploads({ deps, input, uploaded });
    throw error;
  }
}

/** One metadata probe per batch inside dedupe; native records already carry captured schema. Unreadable probes warn and allow.
 * @complexity O(files), no inventory scan. @overallScore 95: concurrent writers can consume space. */
async function assertUploadSpace({ deps, files, submission }: { deps: SubmitFormDeps; files: Record<string, FormFileInput>; submission: FormSubmissionRecord }, _optional = {}): Promise<void> {
  const incomingBytes = Object.values(files).reduce((sum, file) => sum + file.bytes.byteLength, 0);
  if (!incomingBytes || !deps.readUploadFreeBytes) return;
  let free: number | undefined;
  try { free = await deps.readUploadFreeBytes({}, {}); }
  catch { try { deps.logger.warn({ message: "form upload free-disk check unavailable; allowing attachments" }); } catch { /* Logging cannot refuse an upload. */ } return; }
  if (free !== undefined && free - incomingBytes < 512 * 1024 ** 2) throw new FormAttachmentSpaceError({ answers: submission.data, fields: submission.evidence!.fields, ...(deps.uploadSpaceMessage ? { message: deps.uploadSpaceMessage } : {}) });
}

async function discardUploads(
  { deps, input, uploaded }: { deps: SubmitFormDeps; input: SubmitFormInput; uploaded: FormFileReference[] },
  _optional: Record<string, never> = {},
): Promise<void> {
  for (const reference of uploaded) {
    // Retain the original submission failure; a failed cleanup is visible to operators.
    /* Logging cannot replace the original error. */
    await orFallback({
      work: () => deps.files!.discard({ workspaceId: input.workspaceId, reference }),
      fallback: undefined,
      step: "Discard failed form upload",
    }, {
      observe: ({ error: cleanupError }) => deps.logger.warn({ message: "form upload cleanup failed" }, { error: cleanupError }),
    });
  }
}

function dispatchInBackground({ deps }: { deps: SubmitFormDeps }, { dispatch }: Pick<SubmitFormOptional, "dispatch"> = {}): void {
  // Dispatch failures cannot affect an accepted submission or create an unhandled rejection.
  // Never await delivery here: a subscriber sends mail, so awaiting it would reintroduce the
  // response-blocking bug. Persistence/enqueue are awaited; outbox drainage remains background work.
  void Promise.resolve().then(() => (dispatch ?? deps.dispatcher.dispatch.bind(deps.dispatcher))({})).catch((error: unknown) => {
    try { deps.logger.warn({ message: "form outbox dispatch failed" }, { error }); } catch { /* Logging must not reject background work. */ }
  });
}

/** All extensions are opt-in: omitted options preserve the original package submission behavior. */
export interface SubmitFormOptional {
  definitionView?: FormDefinitionViewPort;
  validateEmails?: boolean;
  dispatch?: OutboxDispatcherPort["dispatch"];
  attempts?: SubmissionAttempts;
}
