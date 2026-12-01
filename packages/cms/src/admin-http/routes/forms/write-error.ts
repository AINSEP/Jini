import { ToolInputError } from "@jini-ai/core";
import { RecordVersionConflictError, versionConflictBody } from "@jini-ai/core/optimistic-concurrency";
import { RouteRefusalError } from "@jini-ai/core/errors/route-refusal";

import { ForbiddenError as CommandForbiddenError } from "../../../core/index.js";
import type { OutwardErrorMessage } from "../../http/outward-error-message.js";
import {
  FormDefinitionNotFoundError,
  FormFieldValidationError,
  FormSlugConflictError,
  FormSubmissionNotFoundError,
} from "../../../forms/index.js";

/**
 * @file Shared error -> HTTP refusal mapping for the admin `forms` write routes (errors.spec.md §2/§6).
 */

/** One mapped answer: the HTTP status and the exact JSON body. */
export interface FormsWriteErrorAnswer { status: number; body: Record<string, unknown> }

/** Each recognized write error class and how it answers, in match order. */
const FORMS_WRITE_ERROR_ANSWERS: ReadonlyArray<{ matches: (err: unknown) => boolean; answer: (err: never, message: string) => FormsWriteErrorAnswer }> = [
  { matches: (err) => err instanceof ToolInputError, answer: (err: ToolInputError, message) => ({ status: 400, body: { error: message, code: "VALIDATION_ERROR" } }) },
  { matches: (err) => err instanceof RecordVersionConflictError, answer: (err: RecordVersionConflictError) => ({ status: 409, body: { ...versionConflictBody({ error: err }) } }) },
  { matches: (err) => err instanceof CommandForbiddenError, answer: (err: CommandForbiddenError, message) => ({ status: 403, body: {
    error: message,
    code: "FORBIDDEN",
    details: { permission: err.permission, reason: err.reason },
  } }) },
  { matches: (err) => err instanceof FormFieldValidationError, answer: (err: FormFieldValidationError, message) => formsFieldValidationAnswer({ error: message, fieldErrors: err.fieldErrors }) },
  { matches: (err) => err instanceof FormSlugConflictError, answer: (err: FormSlugConflictError, message) => ({ status: 409, body: { error: message, code: "FORMS_SLUG_CONFLICT", details: { slug: err.slug } } }) },
  { matches: (err) => err instanceof FormDefinitionNotFoundError, answer: (err: FormDefinitionNotFoundError, message) => ({ status: 404, body: { error: message, code: "FORMS_DEFINITION_NOT_FOUND" } }) },
  { matches: (err) => err instanceof FormSubmissionNotFoundError, answer: (err: FormSubmissionNotFoundError, message) => ({ status: 404, body: { error: message, code: "FORMS_SUBMISSION_NOT_FOUND" } }) },
];

/**
 * Refuses with the mapped answer; anything unmapped is rethrown unchanged so the host's error
 * port answers it as an unexpected failure.
 *
 * @complexity O(n) in the fixed mapping table length.
 */
export function rejectFormsWriteError({ err, outwardErrorMessage }: { err: unknown; outwardErrorMessage: OutwardErrorMessage }, _optional: Record<string, never> = {}): never {
  const entry = FORMS_WRITE_ERROR_ANSWERS.find((candidate) => candidate.matches(err));
  if (!entry) throw err;
  // Every matched class is an `Error` subclass, so the host port always receives one.
  throw new RouteRefusalError(entry.answer(err as never, outwardErrorMessage({ error: err as Error })));
}

/** Accept already chosen copy: writes redact through the host, while query errors use literal text. */
export function formsFieldValidationAnswer({ error, fieldErrors }: {
  error: string; fieldErrors: FormFieldValidationError["fieldErrors"];
}, _optional: Record<string, never> = {}): FormsWriteErrorAnswer {
  return { status: 400, body: { error, code: "FORMS_FIELD_VALIDATION_ERROR", details: { fieldErrors } } };
}
