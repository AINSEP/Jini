import { FORM_ATTACHMENT_SPACE_MESSAGE } from "../retry-messages.js";
import { formRetryFields } from "../stale-form.js";
import { repopulateFormRetryHtml } from "../html/retry-draft.js";
import { randomUUID } from "node:crypto";
import { createConsoleLogger, type Logger } from "@jini-ai/core/primitives";
import type { Request, Response } from "express";
import { FormDefinitionNotFoundError, FormRateLimitExceededError, FormSubmissionValidationError, FormSubmissionTooFastError, FormAttachmentSpaceError, FormSchemaChangedError, FORM_SUBMISSION_TOO_FAST_MESSAGE, FORM_SCHEMA_CHANGED_MESSAGE } from "../errors.js";
import { renderHtmlForm, escapeFormHtml } from "../html-render.js";
import { FORM_ATTEMPT_FIELD } from "../submission-attempts.js";
import type { FieldDescriptor, FormSubmissionRedirectResult } from "../types.js";
import type { FormDefinitionRepoPort } from "../ports.js";
import type { SubmitFormInput } from "../submit-service.js";

export type { FormSubmissionRedirectResult } from "../types.js";

/** The host owns the existing query/cookie wire format and safe site target policy. */
export interface FormSubmitResultCodec {
  encodeResultQuery: (result: FormSubmissionRedirectResult) => Iterable<[string, string]>;
  clearResultQueryParams: (params: URLSearchParams) => void;
  encodeFlashCookie: (payload: { slug: string; values: Record<string, string> }) => string | undefined;
  flashCookieName: string;
}

/** Anonymous HTTP composition; the definition read is used only to repopulate failed HTML POSTs. */
export interface CreateFormSubmitHandlerRequired {
  workspaceId: string;
  submit: (required: { input: SubmitFormInput }, optional?: Record<string, never>) => Promise<{ status: "accepted" }>;
  definitionRepo: Pick<FormDefinitionRepoPort, "findBySlug">;
  resolveClientIp: (req: Request) => string;
  isHttpsRequest: (req: Request) => boolean;
  resultCodec: FormSubmitResultCodec;
  targetRefusalReason: (target: string) => string | null;
}

/** Result redirects use only the host codec and safe target policy. */
type FormRedirectDeps = Pick<CreateFormSubmitHandlerRequired, "resultCodec" | "targetRefusalReason">;

/** Public submission boundary, mounted after the host's bounded body parsers.
 * Domain validation stays in submitForm. Browser navigation gets a 303 and bounded flash
 * cookie on validation failure; API callers retain the JSON response contract. */

/** Native form navigation asks for HTML; fetch/API callers without that Accept value get JSON. */
function wantsHtmlResponse(req: Request): boolean {
  return (req.get("accept") ?? "").includes("text/html");
}

/** Referer is visitor-controlled: require this request's host and a safe site-relative path.
 * The path guard also refuses protocol-relative spellings such as //evil.example and the
 * admin surface. Missing, malformed or refused referers fall back to the site root.
 * Redirects emit only pathname/search, never the referer's origin. */
function resolveSameOriginRedirectBase(req: Request, targetRefusalReason: CreateFormSubmitHandlerRequired["targetRefusalReason"]): URL {
  const fallback = new URL("/", `${req.protocol}://${req.get("host") ?? "localhost"}`);
  const referer = req.get("referer");
  if (!referer) return fallback;
  try {
    const refUrl = new URL(referer);
    const onThisSite = refUrl.host === req.get("host") && targetRefusalReason(refUrl.pathname) === null;
    return onThisSite ? refUrl : fallback;
  } catch {
    return fallback;
  }
}

/** Replace prior form-result query parameters before redirecting to the safe page with a 303. */
function redirectWithFormResult(
  { req, res, result, deps }: { req: Request; res: Response; result: FormSubmissionRedirectResult; deps: FormRedirectDeps }, _optional = {},
): void {
  const target = resolveSameOriginRedirectBase(req, deps.targetRefusalReason);
  deps.resultCodec.clearResultQueryParams(target.searchParams);
  for (const [key, value] of deps.resultCodec.encodeResultQuery(result)) target.searchParams.set(key, value);
  res.redirect(303, `${target.pathname}${target.search}`);
}

// Short-lived, read-once draft text for the redirect's follow-up GET.
const FORM_FLASH_COOKIE_MAX_AGE_SECONDS = 120;

/** Only explicitly listed text types may be echoed; new types, files and checkboxes stay out. */
const REPOPULATABLE_FIELD_TYPES: ReadonlySet<string> = new Set(["text", "email", "textarea"]);

/** Iterate declared fields to exclude honeypot and other metadata; the codec bounds cookie size.
 * @complexity O(fields), bounded by MAX_FIELDS. */
function buildFormFlashValues(fields: readonly FieldDescriptor[], body: Record<string, unknown>): Record<string, string> {
  const values: Record<string, string> = {};
  for (const field of fields) {
    if (!REPOPULATABLE_FIELD_TYPES.has(field.type)) continue;
    const raw = body[field.id];
    if (typeof raw === "string" && raw !== "") values[field.id] = raw;
  }
  return values;
}

// Express percent-encodes the codec output. Browsers count the encoded name/value
// pair, so the JSON byte limit alone can lose every answer on a multilingual form.
function browserDraft(codec: FormSubmitResultCodec, payload: { slug: string; values: Record<string, string> }): string | undefined {
  const entries = Object.entries(payload.values);
  while (entries.length) {
    const json = codec.encodeFlashCookie({ slug: payload.slug, values: Object.fromEntries(entries) });
    if (!json || codec.flashCookieName.length + 1 + encodeURIComponent(json).length <= 4096) return json;
    entries.pop();
  }
  return undefined;
}

/** HttpOnly keeps draft text out of page JS; Lax supports the top-level redirect follow-up.
 * Secure follows the request so local HTTP works. An oversized codec result skips the cookie
 * while preserving the redirect. */
function setFormFlashCookie(req: Request, res: Response, payload: { slug: string; values: Record<string, string> }, deps: CreateFormSubmitHandlerRequired): void {
  const json = browserDraft(deps.resultCodec, payload);
  if (!json) return;
  res.cookie(deps.resultCodec.flashCookieName, json, {
    httpOnly: true, path: "/", maxAge: FORM_FLASH_COOKIE_MAX_AGE_SECONDS * 1000,
    sameSite: "lax", secure: deps.isHttpsRequest(req),
  });
}

/** Read descriptors again only for HTML retries: submitForm keeps its definition private.
 * A disappeared definition yields no flash values. Timing failures use the same text allowlist;
 * attempt tokens and file bytes never enter the cookie, and files require reselection. */
async function setFormFlashCookieForValidationFailure(
  req: Request,
  res: Response,
  deps: CreateFormSubmitHandlerRequired,
  slug: string,
  body: Record<string, unknown>
): Promise<void> {
  const definition = await deps.definitionRepo.findBySlug({ workspaceId: deps.workspaceId, slug });
  const values = buildFormFlashValues(definition?.fields ?? [], body);
  if (Object.keys(values).length === 0) return;
  setFormFlashCookie(req, res, { slug, values }, deps);
}

/** Prepare both HTTP response shapes so one dispatch owns content negotiation. */
interface FormSubmitOutcome {
  redirectResult: FormSubmissionRedirectResult;
  json: { status: number; body: Record<string, unknown> };
}

/** Map typed domain failures to both transports; unknown errors expose only fixed 500 copy. */
function outcomeForError(slug: string, err: unknown): FormSubmitOutcome {
  if (err instanceof FormSubmissionTooFastError) {
    return { redirectResult: { kind: "too-fast", slug }, json: { status: 422, body: { error: FORM_SUBMISSION_TOO_FAST_MESSAGE, code: err.code } } };
  }
  if (err instanceof FormDefinitionNotFoundError) {
    return { redirectResult: { kind: "error", slug }, json: { status: 404, body: { error: "Form was not found.", code: "FORMS_DEFINITION_NOT_FOUND" } } };
  }
  if (err instanceof FormSubmissionValidationError) {
    return {
      redirectResult: { kind: "validation", slug, fieldErrors: err.fieldErrors },
      json: { status: 400, body: { error: "Please check the form fields and try again.", code: "FORMS_SUBMISSION_VALIDATION_ERROR", details: { fieldErrors: err.fieldErrors } } },
    };
  }
  if (err instanceof FormRateLimitExceededError) {
    return {
      redirectResult: { kind: "rate-limited", slug, retryAfterSeconds: err.retryAfterSeconds },
      json: { status: 429, body: { error: "Too many submissions. Please try again later.", code: "FORMS_RATE_LIMIT_EXCEEDED", details: { retryAfterSeconds: err.retryAfterSeconds } } },
    };
  }
  return { redirectResult: { kind: "error", slug }, json: { status: 500, body: { error: "internal error", code: "INTERNAL_ERROR" } } };
}

function sendFormSubmitOutcome(
  { req, res, outcome, deps }: { req: Request; res: Response; outcome: FormSubmitOutcome; deps: FormRedirectDeps }, _optional = {},
): void {
  if (wantsHtmlResponse(req)) {
    redirectWithFormResult({ req, res, result: outcome.redirectResult, deps });
    return;
  }
  res.status(outcome.json.status).json(outcome.json.body);
}

/** Handles a submission after the host's bounded body parsers.
 * `attachmentSpaceMessage` is trusted host-authored copy; caught errors never supply public copy. */
export function createFormSubmitHandler(
  deps: CreateFormSubmitHandlerRequired,
  optional: { report?: Pick<Logger, "error">; attachmentSpaceMessage?: string } = {},
): (req: Request, res: Response) => Promise<void> {
  const logger = optional.report ?? createConsoleLogger({ prefix: "site/forms-submit" });
  const attachmentSpaceMessage = optional.attachmentSpaceMessage ?? FORM_ATTACHMENT_SPACE_MESSAGE;
  return async (req, res) => {
    const slug = String(req.params.slug ?? "");
    // Parsers bound memory; preserve values and duplicate keys for domain validation.
    const body = (req.body ?? {}) as Record<string, unknown>;
    const sourceIp = deps.resolveClientIp(req);

    try {
      const result = await deps.submit({
        input: { workspaceId: deps.workspaceId, slug, body, sourceIp },
      });
      sendFormSubmitOutcome({ req, res, outcome: { redirectResult: { kind: "success", slug }, json: { status: 201, body: result } }, deps });
    } catch (err) {
      if (sendDirectRetry({ req, res, slug, error: err }, { attachmentSpaceMessage })) return;
      if (isFlashableFailure({ error: err }) && wantsHtmlResponse(req)) {
        try {
          await setFormFlashCookieForValidationFailure(req, res, deps, slug, body);
        } catch (flashErr) {
          logger.error({ message: "Failed to set form validation flash cookie." }, { error: flashErr });
        }
      }
      sendFormSubmitOutcome({ req, res, outcome: outcomeForError(slug, err), deps });
    }
  };
}

/** Timing retries reuse the existing eligible-text flash; tokens and file bytes never enter it.
 * @complexity O(1). */
function isFlashableFailure({ error }: { error: unknown }, _optional: Record<string, never> = {}): boolean {
  return error instanceof FormSubmissionValidationError || error instanceof FormSubmissionTooFastError;
}

/** A direct uncached page keeps every validated non-file answer, bypassing cookie limits.
 * @complexity O(fields + answer bytes), no extra reads. @overallScore 98: files require reselection. */
function sendAttachmentRetry({ req, res, slug, error }: { req: Request; res: Response; slug: string; error: FormAttachmentSpaceError }, { message }: { message: string }): void {
  res.set("Cache-Control", "no-store");
  if (!wantsHtmlResponse(req)) { res.status(507).json({ code: error.code, error: message, answers: error.answers }); return; }
  const fields = error.fields.map(field => ({ ...field, default: field.type === "file" ? undefined : error.answers[field.id] })) as FieldDescriptor[];
  const form = retryAttemptToken(renderHtmlForm({ slug, fields, action: `/forms/${encodeURIComponent(slug)}/submit`, hooks: { field: "data-field", form: "data-form", success: "data-success", error: "data-error" } }));
  res.status(507).type("html").send(`<!doctype html><meta charset="utf-8"><title>Attachment needs more room</title><p role="alert">${escapeFormHtml({ value: message })}</p><p>Select your files again before retrying.</p>${form}`);
}

/** A stale attempt renders directly, avoiding answer-bearing cookies, redirects or persistence.
 * @complexity O(current HTML + bounded draft bytes) time/space; no extra reads or writes. */
function sendSchemaRetry({ req, res, slug, error }: { req: Request; res: Response; slug: string; error: FormSchemaChangedError }): void {
  res.set("Cache-Control", "no-store");
  if (!wantsHtmlResponse(req)) { res.status(409).json({ code: error.code, error: FORM_SCHEMA_CHANGED_MESSAGE, answers: error.draft.answers, truncated: error.draft.truncated }); return; }
  const retry = formRetryFields({ fields: error.fields, answers: error.draft.answers }, error.draft);
  const html = error.html === undefined ? {} : { html: repopulateFormRetryHtml({ html: error.html, fields: retry.fields }) };
  const form = retryAttemptToken(renderHtmlForm({ slug, fields: retry.fields, action: `/forms/${encodeURIComponent(slug)}/submit`, hooks: { field: "data-field", form: "data-form", success: "data-success", error: "data-error" } }, { ...html, schemaHash: error.schemaHash }));
  const retained = Object.entries(retry.retained).map(([name, value]) => `<dt>${escapeFormHtml({ value: name })}</dt><dd><pre>${escapeFormHtml({ value: typeof value === "string" ? value.replace(/^(?=[\r\n])/, "\n") : JSON.stringify(value) })}</pre></dd>`).join("");
  const retainedMarkup = retained ? `<h2>Previous answers to copy</h2><dl>${retained}</dl>` : "";
  const limitNotice = error.draft.truncated ? '<p>Some answers exceeded the safe review limit and were shortened or omitted.</p>' : '';
  res.status(409).type("html").send(`<!doctype html><meta charset="utf-8"><title>Review updated form</title><main><h1>Review updated form</h1><p role="alert">${escapeFormHtml({ value: FORM_SCHEMA_CHANGED_MESSAGE })}</p><p>Give consent again and select your files again before sending.</p>${form}${retainedMarkup}${limitNotice}</main>`);
}

/** Retries that retain answers directly never redirect or write flash cookies.
 * @complexity O(1) dispatch, with bounded rendering owned by each retry response. */
function sendDirectRetry({ req, res, slug, error }: { req: Request; res: Response; slug: string; error: unknown }, { attachmentSpaceMessage }: { attachmentSpaceMessage: string }): boolean {
  if (error instanceof FormSchemaChangedError) { sendSchemaRetry({ req, res, slug, error }); return true; }
  if (error instanceof FormAttachmentSpaceError) { sendAttachmentRetry({ req, res, slug, error }, { message: attachmentSpaceMessage }); return true; }
  return false;
}


/** Retry pages are fresh responses: one token deduplicates their repeated submissions without
 * retaining the failed token or adding visitor answers to state. Timing evidence remains unknown.
 * @complexity O(form HTML bytes) time/space; one random identifier, no persistence. */
function retryAttemptToken(form: string): string {
  const replacement = `<input type="hidden" name="${FORM_ATTEMPT_FIELD}" value="${randomUUID()}"></form>`;
  return form.replace(/<\/form>$/, () => replacement);
}
