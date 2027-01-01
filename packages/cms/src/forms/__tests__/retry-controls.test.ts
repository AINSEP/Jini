import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { test } from "vitest";
import { injectFormSubmissionResultIntoHtml } from "../result-html.js";

const markup = { successClass: "success", errorClass: "error", fieldErrorClass: "field-error",
  hooks: { form: "data-form", success: "data-success", error: "data-error" } };
const feedback = { validationMessages: () => [], validationSummary: "Check fields", tooFast: "Wait",
  rateLimited: () => "Retry later", error: "Try again" };

test.each(["name='note'", "name=note", 'name = "note"', 'name="note"'])("restore the actual named control for %s", name => {
  const html = `<form data-form-slug="contact"><input name="city" data-name="note" value="Kyoto"><input ${name}></form>`;
  const result = { kind: "too-fast" as const, slug: "contact", values: { note: "Hello 🐬" } };
  const form = JSDOM.fragment(injectFormSubmissionResultIntoHtml({ html, result, markup, feedback }));
  assert.deepEqual([...form.querySelectorAll("input")].map(input => input.value), ["Kyoto", "Hello 🐬"]);
});

test.each(["name='note'", "name=note", 'name = "note"'])("restore a textarea with %s without disturbing adjacent controls", name => {
  const html = `<form data-form-slug="contact"><textarea name="Note">Keep</textarea><textarea ${name}>Old</textarea></form>`;
  const result = { kind: "too-fast" as const, slug: "contact", values: { note: "Hello 🐬" } };
  const form = JSDOM.fragment(injectFormSubmissionResultIntoHtml({ html, result, markup, feedback }));
  assert.deepEqual([...form.querySelectorAll("textarea")].map(input => input.value), ["Keep", "Hello 🐬"]);
});

test("retry values skip inert controls and preserve text that looks like an input", () => {
  const prefix = '<template><input name="note"></template><textarea name="other"><input name="note"></textarea>';
  const html = '<form data-form-slug="contact">' + prefix + '<input name="n&#111;te"></form>';
  const result = { kind: "too-fast" as const, slug: "contact", values: { note: "Hello 🐬" } };
  const updated = injectFormSubmissionResultIntoHtml({ html, result, markup, feedback });
  assert.ok(updated.includes(prefix));
  assert.equal(JSDOM.fragment(updated).querySelector("input")?.value, "Hello 🐬");
});
