import assert from "node:assert/strict";
import { test } from "vitest";
import { injectFormSubmissionResultIntoHtml } from "../../../../forms/result-html.js";

test("native retry rendering uses the live English default regardless of form language", () => {
  const markup = { successClass: "success", errorClass: "error", fieldErrorClass: "field-error",
    hooks: { form: "data-form", success: "data-success", error: "data-error" } };
  const feedback = {
    validationMessages: () => [], validationSummary: "Check fields.", tooFast: "Wait.", rateLimited: () => "Wait.", error: "Try again.",
  };
  for (const lang of [' lang="es-MX"', ""]) {
    const html = `<html lang="fr"><form${lang} data-form-slug="contact"><div data-error data-form-slug="contact" hidden></div></form></html>`;
    const message = "Your form is too large and has not been sent. Shorten your answers or choose fewer or smaller files, then submit again.";
    assert.equal(injectFormSubmissionResultIntoHtml({ html, result: { kind: "too-large", slug: "contact" }, markup, feedback }),
      html.replace(' hidden></div>', `>${message}</div>`));
  }
});
