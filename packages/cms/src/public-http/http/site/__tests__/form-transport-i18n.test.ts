import assert from "node:assert/strict";
import { test } from "vitest";
import { FORM_VALIDATION_COPY, FORM_TRANSPORT_FAILURE_COPY, formTransportFailureCopy } from "../form-validation-i18n.js";
import { inspectFormLabels } from "../form-label-inspection.js";
import { formDocumentLocale } from "../../../../forms/validation-messages.js";
import { injectFormSubmissionResultIntoHtml } from "../../../../forms/result-html.js";

test("transport retry guidance covers every supported form locale with distinct nonempty messages", () => {
  assert.deepEqual(Object.keys(FORM_TRANSPORT_FAILURE_COPY).sort(), Object.keys(FORM_VALIDATION_COPY).sort());
  for (const [locale, row] of Object.entries(FORM_TRANSPORT_FAILURE_COPY)) {
    assert.deepEqual(Object.keys(row).sort(), ["malformed", "too-large"]);
    for (const failure of ["malformed", "too-large"] as const) {
      assert.notEqual(row[failure].trim(), "", locale);
      if (locale !== "en") assert.notEqual(row[failure], FORM_TRANSPORT_FAILURE_COPY.en![failure], locale);
    }
    assert.notEqual(row.malformed, row["too-large"], locale);
  }
});

test("transport copy shares validation locale fallback and refuses prototype names", () => {
  for (const [locale, key] of [
    ["fr-CA", "fr"], ["es-MX", "es"], ["pt", "pt-BR"], ["pt-PT", "pt-BR"],
    ["ZH-hant", "zh-TW"], ["zh-SG", "zh-CN"], ["PT-br", "pt-BR"],
    ["unknown", "en"], ["", "en"], ["constructor", "en"], ["__proto__", "en"],
  ]) assert.equal(formTransportFailureCopy({ locale: locale! }), FORM_TRANSPORT_FAILURE_COPY[key!]);
  assert.deepEqual(formTransportFailureCopy({ locale: "es-MX" }), {
    malformed: "No se ha podido leer el formulario y no se ha enviado. Recarga la página, introduce tus respuestas y vuelve a seleccionar los archivos antes de enviarlo.",
    "too-large": "El formulario es demasiado grande y no se ha enviado. Acorta tus respuestas o elige menos archivos o archivos más pequeños y vuelve a enviarlo.",
  });
});

test("native retry rendering uses the form language before the document language", () => {
  const markup = { successClass: "success", errorClass: "error", fieldErrorClass: "field-error",
    hooks: { form: "data-form", success: "data-success", error: "data-error" } };
  const feedback = {
    validationMessages: () => [], validationSummary: "Check fields.", tooFast: "Wait.", rateLimited: () => "Wait.", error: "Try again.",
    transportFailure: ({ html, formHtml, failure }: { html: string; formHtml: string; failure: "malformed" | "too-large" }) => {
      const { formLocale } = inspectFormLabels({ formHtml, fields: [] });
      return formTransportFailureCopy({ locale: formLocale || formDocumentLocale({ html }) })[failure];
    },
  };
  for (const lang of [' lang="es-MX"', ""]) {
    const html = `<html lang="fr"><form${lang} data-form-slug="contact"><div data-error data-form-slug="contact" hidden></div></form></html>`;
    const message = lang ? "El formulario es demasiado grande y no se ha enviado. Acorta tus respuestas o elige menos archivos o archivos más pequeños y vuelve a enviarlo."
      : "Votre formulaire est trop volumineux et n’a pas été envoyé. Raccourcissez vos réponses ou choisissez moins de fichiers ou des fichiers plus petits, puis réessayez.";
    assert.equal(injectFormSubmissionResultIntoHtml({ html, result: { kind: "too-large", slug: "contact" }, markup, feedback }),
      html.replace(' hidden></div>', `>${message}</div>`));
  }
});
