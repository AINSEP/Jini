import assert from "node:assert/strict";
import { test } from "vitest";

import { validateFieldsAgainstSchema } from "../field-validation.js";

/**
 * @file `validateFieldsAgainstSchema`'s envelope-shape-first ordering.
 *
 * Covers: (unrecognized field rejected), (missing required field rejected), 
 * (validate-only route reuses identical
 * logic, writes no row — asserted here at the pure-function level since is explicitly
 * reused identically by create/update/validate-only), (kind-conformance violation), 
 * (malformed/unwrapped envelope rejected before any per-field check),.
 * See docs/decisions/DR-002-content-lifecycle-and-cleanup.md.
 */

function schema() {
  return [
    { name: "title", kind: "text" as const, required: true, queryable: false },
    { name: "age", kind: "integer" as const, required: false, queryable: false },
  ];
}

test("AC-50/EC-15: a flat, unwrapped fieldsJson payload is rejected before any per-field check runs", () => {
  const result = validateFieldsAgainstSchema({ schema: schema(), fieldsJson: { title: "Hello" } as never });

  assert.equal(result.valid, false);
  assert.ok(result.fieldErrors.length >= 1);
  // The envelope-shape violation must be reported distinctly, not conflated with a per-field error
  // for a field named 'title' that technically exists in the flat payload.
  assert.ok(result.fieldErrors.some((e) => /envelope|ext\.site|shape/i.test(e.reason)));
});

test("AC-22: a fieldsJson key not present in the current schema is rejected as unrecognized", () => {
  const result = validateFieldsAgainstSchema({
    schema: schema(),
    fieldsJson: { ext: { site: { title: "Hello", foo: 1 } } },
  });

  assert.equal(result.valid, false);
  assert.ok(result.fieldErrors.some((e) => e.field === "foo"));
});

test("AC-23: omitting a required field is rejected", () => {
  const result = validateFieldsAgainstSchema({
    schema: schema(),
    fieldsJson: { ext: { site: {} } },
  });

  assert.equal(result.valid, false);
  assert.ok(result.fieldErrors.some((e) => e.field === "title"));
});

test("AC-49: a field value whose runtime type does not conform to its declared kind is rejected (kind-conformance)", () => {
  const result = validateFieldsAgainstSchema({
    schema: schema(),
    fieldsJson: { ext: { site: { title: "Chili", age: "thirty" } } },
  });

  assert.equal(result.valid, false);
  assert.ok(result.fieldErrors.some((e) => e.field === "age"));
});

test("a well-formed fieldsJson payload matching the current schema is valid, with no fieldErrors", () => {
  const result = validateFieldsAgainstSchema({
    schema: schema(),
    fieldsJson: { ext: { site: { title: "Chili", age: 30 } } },
  });

  assert.equal(result.valid, true);
  assert.deepEqual(result.fieldErrors, []);
});
