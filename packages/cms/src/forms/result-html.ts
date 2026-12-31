import { parseFragment, type DefaultTreeAdapterMap } from "parse5";
import { attribute, elements } from "./html/form-tree.js";
import type {} from "@jini-ai/core";
import { escapeHtml } from "@jini-ai/core/text";
import type { FormHtmlHooks } from "./html-render.js";
import type { FormSubmissionRedirectResult, FormTransportFailure } from "./types.js";
import { DEFAULT_FORM_TRANSPORT_FAILURE_COPY } from "./transport-failure-copy.js";

// Renderers pre-build stable hidden slots without request state. The host splices the outcome
// after the full document exists, so native POST/redirect feedback works with JavaScript disabled.
// Request, cookie and query parsing remain with the host; this module only decorates resolved HTML.

/** Un-hides the success-message sibling {@link renderFormSuccessSlot} pre-rendered for `slugPattern`
 *  (already both HTML- and regex-escaped by the caller). Matches on the GENERIC `${markup.successClass}`
 *  class + `data-form-slug` attribute — never a widget-specific legacy class/attribute — so this
 *  splice works for any form-rendering widget, not just `contact-form` (2026-08-31 generalization).
 *  A replacer FUNCTION, not a replacement string — the spliced-in text can itself contain
 *  `$`-prefixed sequences (`$&`, `$1`, ...) that `String.prototype.replace` would otherwise
 *  reinterpret as its own replacement-pattern syntax, corrupting or duplicating unrelated output; a
 *  function return value is always inserted literally. */
function showFormSuccessMessage({ html, slugPattern, markup }: { html: string; slugPattern: string; markup: Parameters<typeof injectFormSubmissionResultIntoHtml>[0]["markup"] }, _optional = {}): string {
  const successRegex = new RegExp(`(<div class="[^"]*\\b${markup.successClass}\\b[^"]*" data-form-slug="${slugPattern}"[^>]*) hidden>`, "i");
  const plainRegex = new RegExp(`(<div ${markup.hooks.success} data-form-slug="${slugPattern}"[^>]*) hidden>`, "i");
  return html.replace(successRegex, (_match, openTag: string) => `${openTag}>`)
    .replace(plainRegex, (_match, openTag: string) => `${openTag}>`);
}

/** Un-hides the form-level error-summary slot with `message` (a fixed string the host supplies — never attacker-controlled — for the `rate-limited`/`error` cases and the validation
 *  banner; see {@link showFieldErrors} for the one case where the text IS attacker-controlled).
 *  Matches on the generic class/attribute, same reasoning as {@link showFormSuccessMessage}. */
function showFormErrorSummary({ formHtml, slugPattern, message, markup }: { formHtml: string; slugPattern: string; message: string; markup: Parameters<typeof injectFormSubmissionResultIntoHtml>[0]["markup"] }, _optional = {}): string {
  const errorRegex = new RegExp(`(<div class="[^"]*\\b${markup.errorClass}\\b[^"]*" data-form-slug="${slugPattern}"[^>]*) hidden><\\/div>`, "i");
  const plainRegex = new RegExp(`(<div ${markup.hooks.error} data-form-slug="${slugPattern}"[^>]*) hidden><\\/div>`, "i");
  return formHtml.replace(errorRegex, (_match, openTag: string) => `${openTag}>${message}</div>`)
    .replace(plainRegex, (_match, openTag: string) => `${openTag}>${message}</div>`);
}

/** Un-hides each per-field error slot named in `fieldErrors` with its localized, HTML-escaped
 *  instruction. `field` came off `readFieldErrorsFromQuery` — a visitor-controlled query string —
 *  and messages include server-rendered labels, so both get `escapeHtml`; a slot naming a field the form
 *  doesn't actually have (stale/forged) simply never matches and is a no-op for that one entry, not
 *  a partial-corruption risk. The field wrapper/error classes are already
 *  form-generic hooks (not widget-specific), so no change was needed here for the
 *  2026-08-31 generalization beyond moving the function. */
function showFieldErrors({ formHtml, fieldErrors, markup }: { formHtml: string; fieldErrors: ReadonlyArray<{ field: string; message: string }>; markup: Parameters<typeof injectFormSubmissionResultIntoHtml>[0]["markup"] }, _optional = {}): string {
  return fieldErrors.reduce((updated, { field, message }) => {
    const fieldPattern = RegExp.escape(escapeHtml({ text: field }));
    const fieldErrorRegex = new RegExp(`(<div class="${markup.fieldErrorClass}" data-field="${fieldPattern}"[^>]*) hidden></div>`, "i");
    return updated.replace(fieldErrorRegex, (_match, openTag: string) => `${openTag}>${escapeHtml({ text: message })}</div>`);
  }, formHtml);
}

/** Restores one real `value` attribute, or inserts it before the original closing marker.
 * Tokenize whole attributes so `data-default-value` and `value=...` inside a quoted
 * neighbor cannot be mistaken for the input's value. Unquoted values and whitespace
 * around `=` are valid HTML too. Preserve `/>` for themes using that closing shape.
 * A replacement is assembled from slices so visitor text such as `$&` stays literal.
 * @complexity O(tag.length).
 */
function setInputValueAttr({ tag, escapedValue }: { tag: string; escapedValue: string }, _optional = {}): string {
  const attributes = /([\t\n\f\r ]+)([^\s"'<>/=]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'`=<>]*?)(?=\s|\/?>))?/g;
  for (const attribute of tag.matchAll(attributes)) {
    if (attribute[2]!.toLowerCase() !== "value") continue;
    const replacement = `${attribute[1]}value="${escapedValue}"`;
    return tag.slice(0, attribute.index) + replacement + tag.slice(attribute.index + attribute[0].length);
  }
  const selfClosing = /\/>$/.test(tag);
  const beforeClose = tag.slice(0, tag.length - (selfClosing ? 2 : 1)).trimEnd();
  return `${beforeClose} value="${escapedValue}"${selfClosing ? "/>" : ">"}`;
}

/** Re-populates ONE field's rendered value from the validation flash (2026-08-31 field-wipe fix) —
 *  tries the field's `<textarea name="FIELD">` shape first, then its `<input name="FIELD">` shape;
 *  exactly one ever matches (a field renders as one element kind), so trying both and keeping
 *  whichever changed the string is cheaper than threading the field's own type through this
 *  string-splice layer, which otherwise has no reason to know it. A field id naming an element this
 *  form doesn't have (stale/forged flash) is a silent no-op, same discipline as {@link showFieldErrors}.
 *  The `<input>` match is bounded to `[^>]*>` — a single `>` closes it, same bounding discipline every
 *  other regex in this file uses — so it can never swallow a neighboring tag; {@link setInputValueAttr}
 *  then decides whether that closing `>` was itself `/>` (2026-09-03 fix: previously REQUIRED `/>`, so
 *  a standard HTML5 `<input name="x">` — no XHTML self-close — never matched at all and silently kept
 *  its wiped value). A replacer FUNCTION for the same `$&`/`$1` corruption reason documented on
 *  {@link showFormSuccessMessage}. @complexity O(html.length) per call — two regex passes, the
 *  second only executed when the first did not match. */
// The original regex approach above also matched data-name and case variants.
// Use parser offsets to preserve the original tag spelling and all neighboring markup.
function showOneFieldValue({ html, node, value }: { html: string; node: DefaultTreeAdapterMap["element"]; value: string }): string {
  const location = node.sourceCodeLocation;
  if (!location?.startTag) return html;
  const { startOffset, endOffset } = location.startTag;
  const escapedValue = escapeHtml({ text: value });
  if (node.tagName === "textarea") {
    if (!location.endTag) return html;
    const content = escapedValue.replace(/^(?=[\r\n])/, "\n");
    return html.slice(0, endOffset) + content + html.slice(location.endTag.startOffset);
  }
  const tag = html.slice(startOffset, endOffset);
  return html.slice(0, startOffset) + setInputValueAttr({ tag, escapedValue }) + html.slice(endOffset);
}

/** Re-populates every field named in `values` (already filtered to repopulatable, non-sensitive
 *  field types and HTML-escaped-safe raw strings by the caller — see the host's flash-value
 *  builder) into `formHtml`. `undefined` (no flash present, or a plain success/
 *  rate-limited/error result) is a byte-identical no-op. @complexity O(n) reduce over `values`'
 *  entries, each doing {@link showOneFieldValue}'s own bounded work. */
function showFieldValues({ formHtml, values }: { formHtml: string; values: Readonly<Record<string, string>> | undefined }, _optional = {}): string {
  if (!values) return formHtml;
  const pending = new Map(Object.entries(values));
  if (!pending.size) return formHtml;
  const fragment = parseFragment(formHtml, { sourceCodeLocationInfo: true });
  const edits = [];
  for (const node of elements({ nodes: fragment.childNodes })) {
    if (node.tagName !== "input" && node.tagName !== "textarea") continue;
    const name = attribute({ node, name: "name" });
    if (name === undefined || !pending.has(name)) continue;
    edits.push({ node, value: pending.get(name)!, offset: node.sourceCodeLocation!.startOffset });
    pending.delete(name);
  }
  // Edit from the end so each parser offset still points into the original prefix.
  edits.sort((a, b) => b.offset - a.offset);
  return edits.reduce((html, edit) => showOneFieldValue({ html, ...edit }), formHtml);
}

/** The `"validation"` outcome for one matched `<form>` block: per-field messages (labels read from
 *  the form's own markup, copy in the document's language), re-populated values, and the summary.
 *  An HTML-mode form (the host form hook) lists every message in its summary; a Builder form shows the
 *  generic line because its per-field messages already sit beside each field. A result with no field
 *  errors still produces one generic "check this field" message. @complexity O(formHtml.length) per
 *  field error. */
function showValidationResult(
  { html, originalForm, slugPattern, result, markup, feedback }: { html: string; originalForm: string; slugPattern: string; result: Extract<FormSubmissionRedirectResult, { kind: "validation" }>; markup: Parameters<typeof injectFormSubmissionResultIntoHtml>[0]["markup"]; feedback: Parameters<typeof injectFormSubmissionResultIntoHtml>[0]["feedback"] },
  _optional = {},
): string {
  const authored = originalForm.includes(`${markup.hooks.form}=`);
  const messages = feedback.validationMessages({
    html,
    formHtml: originalForm,
    errors: result.fieldErrors.length ? result.fieldErrors : [{ field: "", reason: "invalid" }],
  });
  return showFormErrorSummary({ formHtml: showFieldValues({ formHtml: showFieldErrors({ formHtml: originalForm, fieldErrors: messages, markup }), values: result.values }), slugPattern, message: authored ? messages.map(({ message }) => escapeHtml({ text: message })).join(" ") : feedback.validationSummary, markup });
}

/** Rebuilds the one matched `<form>` block for `result`'s outcome (success hides it; every other
 *  outcome reveals its error summary). The success MESSAGE slot sits outside the form and is shown
 *  separately by the caller. @complexity O(formHtml.length), plus {@link showValidationResult}'s own
 *  work for `"validation"`. */
function updateFormForResult(
  { html, originalForm, slugPattern, result, markup, feedback }: { html: string; originalForm: string; slugPattern: string; result: FormSubmissionRedirectResult; markup: Parameters<typeof injectFormSubmissionResultIntoHtml>[0]["markup"]; feedback: Parameters<typeof injectFormSubmissionResultIntoHtml>[0]["feedback"] },
  _optional = {},
): string {
  if (result.kind === "success") return originalForm.replace(/^<form /, "<form hidden ");
  if (result.kind === "validation") return showValidationResult({ html, originalForm, slugPattern, result, markup, feedback });
  if (result.kind === "too-fast") return showFormErrorSummary({ formHtml: showFieldValues({ formHtml: originalForm, values: result.values }), slugPattern, message: feedback.tooFast, markup });
  if (result.kind === "malformed" || result.kind === "too-large") {
    const message = feedback.transportFailure?.({ html, formHtml: originalForm, failure: result.kind }) ?? DEFAULT_FORM_TRANSPORT_FAILURE_COPY[result.kind];
    return showFormErrorSummary({ formHtml: originalForm, slugPattern, message: escapeHtml({ text: message }), markup });
  }
  if (result.kind === "rate-limited") {
    return showFormErrorSummary({ formHtml: originalForm, slugPattern, message: feedback.rateLimited({ retryAfterSeconds: result.retryAfterSeconds }), markup });
  }
  return showFormErrorSummary({ formHtml: originalForm, slugPattern, message: feedback.error, markup });
}

/**
 * Splices a {@link FormSubmissionRedirectResult} into an already-fully-rendered page's HTML,
 * targeting the ONE form widget instance whose `data-form-slug` matches `result.slug` — every
 * other form on the page (a different widget instance, a different form-rendering widget type, or
 * none at all) is left byte-for-byte unchanged. Called once per response, AFTER every render path
 * has already produced its final HTML string.
 *
 * Keys the match on the GENERIC `data-form-slug` attribute, not a widget-specific one
 * (2026-08-31 generalization) — any widget built on {@link renderFormSuccessSlot}/
 * {@link renderFormErrorSlot}/a `<form>` carrying the host's form class gets this splice for free, without
 * this function knowing that widget's name.
 *
 * A `result` for a slug that never appears in `html` (a stale or forged query string pointing at a
 * widget this particular page doesn't have) is a silent no-op: `html` comes back byte-identical,
 * never a crash or a misapplied result on the wrong form.
 * @complexity O(html.length) for the initial `<form>` scan, then O(formHtml.length) for the chosen
 * outcome's own splice (bounded by `result.fieldErrors.length`/`values` size for `"validation"`,
 * themselves already capped upstream).
 */
export function injectFormSubmissionResultIntoHtml(
  { html, result, markup, feedback }: {
    html: string; result: FormSubmissionRedirectResult | undefined;
    markup: { successClass: string; errorClass: string; fieldErrorClass: string; hooks: Pick<FormHtmlHooks, "form" | "success" | "error"> };
    feedback: {
      validationMessages: (required: { html: string; formHtml: string; errors: ReadonlyArray<{ field: string; reason: string }> }, optional?: Record<string, never>) => Array<{ field: string; message: string }>;
      validationSummary: string; tooFast: string;
      /** Localized plain text, selected from the matched form/document language by the host. */
      transportFailure?: (required: { html: string; formHtml: string; failure: FormTransportFailure }, optional?: Record<string, never>) => string;
      rateLimited: (required: { retryAfterSeconds: number }, optional?: Record<string, never>) => string;
      error: string;
    };
  }, _optional = {},
): string {
  if (!result) return html;
  const slugPattern = RegExp.escape(escapeHtml({ text: result.slug }));
  const formRegex = new RegExp(`<form\\b[^>]*data-form-slug="${slugPattern}"[^>]*>[\\s\\S]*?<\\/form>`, "i");
  const formMatch = formRegex.exec(html);
  if (!formMatch) return html;
  const originalForm = formMatch[0];

  const updatedForm = updateFormForResult({ html, originalForm, slugPattern, result, markup, feedback });

  // The success slot sits BEFORE the `<form>` in document order, so it must be revealed as a
  // SEPARATE regex pass over the already-rebuilt string, never by combining offsets from two
  // different splices into one manual slice — `formMatch.index` was measured against the ORIGINAL
  // `html`, and no longer lines up with anything once an earlier edit shifts every byte after it.
  const withUpdatedForm = html.slice(0, formMatch.index) + updatedForm + html.slice(formMatch.index + originalForm.length);
  return result.kind === "success" ? showFormSuccessMessage({ html: withUpdatedForm, slugPattern, markup }) : withUpdatedForm;
}

