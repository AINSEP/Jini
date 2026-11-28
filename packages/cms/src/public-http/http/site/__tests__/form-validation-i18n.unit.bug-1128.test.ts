import assert from "node:assert/strict";
import { test } from "vitest";
import { formValidationCopy } from "../form-validation-i18n.js";

test("BUG J-B36: an unknown locale named constructor falls back to English copy", () => {
  assert.deepEqual(formValidationCopy({ locale: "constructor" }), [
    "Please enter {label}.", "Please select {label}.", "Please shorten {label}.",
    "Please check {label}.", "this field", "Please keep {label} to {max} characters or fewer.",
  ]);
});
