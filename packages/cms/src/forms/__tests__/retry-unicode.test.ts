import { boundedFormRetryDraft } from "../stale-form.js";
import assert from "node:assert/strict";
import { test } from "vitest";
import { decodeFormFlashCookieValue, encodeFormFlashCookieValue } from "../result-flash.js";

const prefix = "س".repeat(299);
const payload = { slug: "contact", values: { message: prefix + "🐬 more", short: prefix.slice(1) + "🐬" } };
const expected = { slug: payload.slug, values: { message: prefix, short: payload.values.short } };

test("a validation preview ends before an emoji that straddles the length limit", () => {
  assert.equal(encodeFormFlashCookieValue({ payload }), JSON.stringify(expected));
});

test("reading a long draft keeps only complete characters within the preview budget", () => {
  assert.deepEqual(decodeFormFlashCookieValue({ raw: JSON.stringify(payload) }), expected);
});

test("a stale form preserves a copyable prefix without a partial emoji", () => {
  const message = "س".repeat(4999);
  const draft = boundedFormRetryDraft({ body: { message: message + "🐬 more" } });
  assert.deepEqual(draft.truncatedFields, ["message"]);
  assert.equal(draft.answers.message, message);
});
