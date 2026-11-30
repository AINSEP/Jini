import assert from "node:assert/strict";
import { test } from "vitest";
import { ValueValidationFailedError } from "@jini-ai/core/settings";
import { parseFormDeliveryBindings } from "../form-delivery.js";

test("a vendor-shaped secret under an ordinary delivery config key is refused before job serialization", () => {
  const secrets = ["gh" + "p_" + "x".repeat(36), "sk-" + "ant-" + "y".repeat(95), "AI" + "za" + "z".repeat(35)];
  for (const secret of secrets) {
    for (const config of [{ column: secret }, { range: { author: [secret, 1] } }]) {
      assert.throws(() => parseFormDeliveryBindings({ value: [
        { bindingId: "b1", adapterId: "rows", connectionRef: "conn-1", enabled: true, config },
      ] }), (error: unknown) => {
        assert.ok(error instanceof ValueValidationFailedError);
        assert.match(error.message, /^Form delivery bindings \(core\.forms\.deliveryBindings\) binding 1: /);
        assert.equal(error.message.includes(secret), false);
        return true;
      });
    }
  }
});

test("ordinary form-delivery config values remain accepted", () => {
  const bindings = [{ bindingId: "b1", adapterId: "rows", connectionRef: "conn-1", enabled: true,
    config: { branch: "main", endpoint: "https://example.com/hook" } }];
  assert.deepEqual(parseFormDeliveryBindings({ value: bindings }), bindings);
});

const targetBinding = { bindingId: "orders", adapterId: "rows", connectionRef: "team-db", enabled: true, config: {} };

test.each([
  { label: "non-string reference", patch: { adapterId: true }, detail: "adapterId must be a non-empty string of at most 256 characters." },
  { label: "empty reference", patch: { connectionRef: "" }, detail: "connectionRef must be a non-empty string of at most 256 characters." },
  { label: "oversize reference", patch: { bindingId: "a".repeat(257) }, detail: "bindingId must be a non-empty string of at most 256 characters." },
  { label: "scalar formIds", patch: { formIds: "checkout" }, detail: "formIds must be a list of form ids (omit it for every form)." },
  { label: "oversize formIds list", patch: { formIds: Array.from({ length: 1001 }, (_, i) => `form-${i}`) }, detail: "formIds has 1001 entries; at most 1000 are allowed (omit formIds to mean every form)." },
  { label: "non-string middle form ID", patch: { formIds: ["checkout", 1, "refund"] }, detail: "every formIds entry must be a non-empty string of at most 256 characters." },
])("rejects $label with field-specific guidance", ({ patch, detail }) => {
  assert.throws(() => parseFormDeliveryBindings({ value: [{ ...targetBinding, ...patch }] }), (error: unknown) =>
    error instanceof ValueValidationFailedError &&
    error.message === `Form delivery bindings (core.forms.deliveryBindings) binding 1: ${detail}`);
});

test("keeps an empty selection distinct from all forms and accepts the maximum explicit list", () => {
  const formIds = Array.from({ length: 1000 }, (_, i) => `form-${i}`);
  const inputs = [
    { ...targetBinding },
    { ...targetBinding, bindingId: "no-forms", formIds: [] },
    { ...targetBinding, bindingId: "a".repeat(256), formIds },
  ];
  assert.deepEqual(parseFormDeliveryBindings({ value: inputs }), inputs);
});


test.each([
  ["scalar list", {}, "must be a JSON list of bindings."],
  ["oversize list", Array.from({ length: 101 }, (_, i) => ({ ...targetBinding, bindingId: `b-${i}` })), "has 101 bindings; at most 100 are allowed. Remove some, then save again."],
  ["non-object binding", [null], "binding 1 must be an object."],
  ["unknown field", [{ ...targetBinding, extra: 1 }], 'binding 1 has unknown field "extra"; allowed fields are bindingId, adapterId, connectionRef, enabled, formIds, config.'],
  ["nonboolean enabled", [{ ...targetBinding, enabled: 1 }], "binding 1: enabled must be true or false."],
  ["non-object config", [{ ...targetBinding, config: [] }], "binding 1: config must be an object (use {} when the destination needs none)."],
  ["duplicate binding", [targetBinding, targetBinding], 'binding 2 repeats bindingId "orders"; give every binding its own id.'],
] as const)("rejects %s without silently cleaning the setting", (_label, value, detail) => {
  assert.throws(() => parseFormDeliveryBindings({ value }),
    (error: unknown) => error instanceof ValueValidationFailedError &&
      error.message === `Form delivery bindings (core.forms.deliveryBindings) ${detail}`);
});

test.each(["Bearer token-value", "Basic dXNlcjpwYXNz", "https://user:password@example.test/hook"])(
  "refuses credential-shaped config values without echoing %s", value => {
    assert.throws(() => parseFormDeliveryBindings({ value: [{ ...targetBinding, config: { nested: [null, { destination: value }] } }] }),
      (error: unknown) => error instanceof ValueValidationFailedError && error.message ===
        'Form delivery bindings (core.forms.deliveryBindings) binding 1: "config.nested.1.destination" holds a value that looks like a credential. Save the secret as a connection and point to it with connectionRef; config holds non-secret settings only.');
  });

test("accepts the binding limit and deep-copies ordinary nested scalars", () => {
  const config = { author: "Basic tier", enabled: false, limit: 3, nested: [null, { name: "News" }] };
  const input = Array.from({ length: 100 }, (_, i) => ({ ...targetBinding, bindingId: `b-${i}`, config }));
  const result = parseFormDeliveryBindings({ value: input });
  assert.deepEqual(result, input);
  config.nested[1] = { name: "Changed" };
  assert.deepEqual(result[0]?.config, { author: "Basic tier", enabled: false, limit: 3, nested: [null, { name: "News" }] });
});

test("refuses nested secret keys and bounds the field name in the diagnostic", () => {
  const key = "x".repeat(81);
  assert.throws(() => parseFormDeliveryBindings({ value: [{ ...targetBinding, [key]: 1 }] }),
    (error: unknown) => error instanceof ValueValidationFailedError && error.message ===
      `Form delivery bindings (core.forms.deliveryBindings) binding 1 has unknown field "${"x".repeat(80)}…"; allowed fields are bindingId, adapterId, connectionRef, enabled, formIds, config.`);
  assert.throws(() => parseFormDeliveryBindings({ value: [{ ...targetBinding, config: { nested: { "API-Key": "hidden" } } }] }),
    (error: unknown) => error instanceof ValueValidationFailedError && error.message ===
      'Form delivery bindings (core.forms.deliveryBindings) binding 1: "config.nested.API-Key" is named like a secret. Save the secret as a connection and point to it with connectionRef; config holds non-secret settings only.');
});
