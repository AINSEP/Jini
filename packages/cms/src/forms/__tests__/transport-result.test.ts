import assert from "node:assert/strict";
import { test } from "vitest";
import { injectFormSubmissionResultIntoHtml } from "../result-html.js";
import { encodeFormSubmissionResultQuery, decodeFormSubmissionResultFromQuery } from "../result-query.js";
import { mergeFormFlashIntoResult } from "../result-flash.js";

const keys = { slug: "form", status: "form_status", errors: "form_errors", retryAfter: "form_retry_after" };
const markup = { successClass: "form-success", errorClass: "form-error", fieldErrorClass: "field-error",
  hooks: { form: "data-host-form", success: "data-host-success", error: "data-host-error" } };
const feedback = { validationMessages: () => [], validationSummary: "Check fields.", tooFast: "Wait.",
  rateLimited: () => "Wait.", error: "Try again." };

for (const kind of ["malformed", "too-large"] as const) {
  test(`${kind} transport outcome round-trips only the slug and fixed status`, () => {
    const result = { kind, slug: "contact" };
    const params = encodeFormSubmissionResultQuery({ result, keys });
    assert.equal(params.toString(), `form=contact&form_status=${kind}`);
    assert.deepEqual(decodeFormSubmissionResultFromQuery({ query: { ...Object.fromEntries(params), form_errors: '[{"field":"secret","reason":"raw parser detail"}]' }, keys }), result);
  });

  test(`${kind} retry never replays a stale validation flash`, () => {
    const result = { kind, slug: "contact" };
    assert.equal(mergeFormFlashIntoResult({ result, flash: { slug: "contact", values: { name: "old answer" } } }), result);
  });
}

test("transport results render actionable fallback copy for builder and authored forms", () => {
  const copy = {
    malformed: "Your form could not be read and has not been sent. Reload the page, enter your answers and select your files again, then submit.",
    "too-large": "Your form is too large and has not been sent. Shorten your answers or choose fewer or smaller files, then submit again.",
  };
  for (const kind of ["malformed", "too-large"] as const) {
    for (const slot of ['class="form-error"', 'data-host-error']) {
      const form = `<form data-form-slug="contact"><div ${slot} data-form-slug="contact" hidden></div><input name="name"><input type="file" name="photo"></form>`;
      assert.equal(injectFormSubmissionResultIntoHtml({ html: form, result: { kind, slug: "contact" }, markup, feedback }),
        form.replace(' hidden></div>', `>${copy[kind]}</div>`));
    }
  }
});

test("transport feedback receives the matched form and escapes localized text literally", () => {
  const form = '<form lang="fr" data-form-slug="contact"><div data-host-error data-form-slug="contact" hidden></div><input name="name"></form>';
  const html = `<html lang="en">${form}</html>`;
  const calls: unknown[] = [];
  const rendered = injectFormSubmissionResultIntoHtml({ html, result: { kind: "too-large", slug: "contact" }, markup,
    feedback: { ...feedback, transportFailure: (input) => { calls.push(input); return 'Réduisez <&> "$& $1 $$" puis réessayez.'; } } });
  assert.deepEqual(calls, [{ html, formHtml: form, failure: "too-large" }]);
  // A replacement callback keeps the expected dollar sequences literal too.
  assert.equal(rendered, html.replace(' hidden></div>', () => '>Réduisez &lt;&amp;&gt; &quot;$&amp; $1 $$&quot; puis réessayez.</div>'));
});
