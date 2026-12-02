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
  { label: "non-list", value: {}, detail: "must be a JSON list of bindings." },
  { label: "too many bindings", value: Array.from({ length: 101 }, (_, i) => ({ ...targetBinding, bindingId: `binding-${i}` })), detail: "has 101 bindings; at most 100 are allowed. Remove some, then save again." },
  { label: "null binding", value: [null], detail: "binding 1 must be an object." },
  { label: "array binding", value: [[]], detail: "binding 1 must be an object." },
  { label: "unknown field", value: [{ ...targetBinding, extra: true }], detail: 'binding 1 has unknown field "extra"; allowed fields are bindingId, adapterId, connectionRef, enabled, formIds, config.' },
  { label: "non-boolean enabled", value: [{ ...targetBinding, enabled: 1 }], detail: "binding 1: enabled must be true or false." },
  { label: "null config", value: [{ ...targetBinding, config: null }], detail: "binding 1: config must be an object (use {} when the destination needs none)." },
  { label: "array config", value: [{ ...targetBinding, config: [] }], detail: "binding 1: config must be an object (use {} when the destination needs none)." },
  { label: "duplicate id", value: [targetBinding, { ...targetBinding, adapterId: "another" }], detail: 'binding 2 repeats bindingId "orders"; give every binding its own id.' },
])("rejects $label with its own rule rather than another guard", ({ value, detail }) => {
  assert.throws(() => parseFormDeliveryBindings({ value }), (error: unknown) =>
    error instanceof ValueValidationFailedError && error.message === `Form delivery bindings (core.forms.deliveryBindings) ${detail}`);
});

test.each([
  "Bearer private-value", "Basic dXNlcjpwYXNz", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature",
  "-----BEGIN RSA PRIVATE KEY-----", "https://user:pass@example.com/hook",
])("rejects credential syntax %s at nested config paths without disclosing it", value => {
  assert.throws(() => parseFormDeliveryBindings({ value: [{ ...targetBinding, config: { targets: [{ value }] } }] }),
    (error: unknown) => error instanceof ValueValidationFailedError && error.message ===
      'Form delivery bindings (core.forms.deliveryBindings) binding 1: "config.targets.0.value" holds a value that looks like a credential. Save the secret as a connection and point to it with connectionRef; config holds non-secret settings only.');
});

test("refuses normalized secret keys and bounds echoed names", () => {
  assert.throws(() => parseFormDeliveryBindings({ value: [{ ...targetBinding, config: { range: { "API-Key": "not-even-a-secret" } } } }] }),
    { message: 'Form delivery bindings (core.forms.deliveryBindings) binding 1: "config.range.API-Key" is named like a secret. Save the secret as a connection and point to it with connectionRef; config holds non-secret settings only.' });
  const longField = "x".repeat(81);
  assert.throws(() => parseFormDeliveryBindings({ value: [{ ...targetBinding, [longField]: true }] }),
    { message: `Form delivery bindings (core.forms.deliveryBindings) binding 1 has unknown field "${"x".repeat(80)}…"; allowed fields are bindingId, adapterId, connectionRef, enabled, formIds, config.` });
});

test("returns independent nested config copies and keeps non-credential Basic labels usable", () => {
  const config = { author: "Basic tier", plan: "Basic dGllcg==", targets: [{ column: "title", count: 0, enabled: false, fallback: null }] };
  const parsed = parseFormDeliveryBindings({ value: [{ ...targetBinding, enabled: false, config }] });
  assert.deepEqual(parsed, [{ ...targetBinding, enabled: false, config }]);
  config.targets[0]!.column = "changed";
  assert.deepEqual(parsed[0]!.config, {
    author: "Basic tier", plan: "Basic dGllcg==", targets: [{ column: "title", count: 0, enabled: false, fallback: null }],
  });
});
