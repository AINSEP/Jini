import assert from "node:assert/strict";
import { test } from "vitest";
import { executeCommand } from "../../core/index.js";
import { FormFieldValidationError } from "../errors.js";
import { createFormAuthoring } from "../html/authoring-adapter.js";
import { InMemoryFormDefinitionRepo } from "../repo.memory.js";
import type { NotifyConfig } from "../types.js";
import { createFormDefinition, updateFormDefinition, MAX_NOTIFY_RECIPIENTS } from "../write-service.js";
import { InMemoryChangeSetRepo } from "./change-set.fixture.js";

const identity = { workspaceId: "w", actor: { id: "admin", kind: "user" as const } };
const input = {
  ...identity, name: "Contact", slug: "contact",
  fields: [{ id: "topic", label: "Topic", type: "text" as const, required: false }],
};
const condition = { field: "topic", op: "equals" as const, value: "Sales" };
const when = { match: "all" as const, rules: [condition] };
const route = { when, recipients: ["sales@example.org"] };
const notify: NotifyConfig = { enabled: true, recipients: ["support@example.org"], routes: [route] };

function makeDeps() {
  let counter = 0;
  return {
    repo: new InMemoryFormDefinitionRepo(),
    clock: { nowMs: () => Date.parse("2026-07-13T00:00:00.000Z") },
    idGen: { newId: () => `id-${++counter}` },
    changeSets: new InMemoryChangeSetRepo(), executeCommand,
    authorize: async () => ({ allowed: true, reason: "ok" }),
    permission: "admin.forms.manage", reservedSlugs: new Set<string>(),
  };
}

function invalidRoute(error: unknown) {
  assert.ok(error instanceof FormFieldValidationError);
  assert.deepEqual(error.fieldErrors.map(entry => entry.field), ["notify.routes"]);
  return true;
}

for (const [name, routes] of [
  ["a non-array", {}],
  ["an absent route", [null]],
  ["an empty address list", [{ when, recipients: [] }]],
  ["an invalid address", [{ when, recipients: ["bad"] }]],
  ["a nested address list", [{ when, recipients: [["sales@example.org"]] }]],
  ["a disjunction", [{ ...route, when: { ...when, match: "any" } }]],
  ["no conditions", [{ ...route, when: { ...when, rules: [] } }]],
  ["a missing field", [{ ...route, when: { ...when, rules: [{ ...condition, field: "gone" }] } }]],
  ["an unknown operator", [{ ...route, when: { ...when, rules: [{ ...condition, op: "contains" }] } }]],
  ["a non-string value", [{ ...route, when: { ...when, rules: [{ ...condition, value: 1 }] } }]],
] as const) {
  test(`create rejects ${name} at notify.routes before storage`, async () => {
    const deps = makeDeps();
    await assert.rejects(createFormDefinition({ deps, input }, {
      notify: { ...notify, routes } as unknown as NotifyConfig,
    }), invalidRoute);
    assert.deepEqual(await deps.repo.list({ workspaceId: identity.workspaceId }), []);
  });
}

test("a legacy update preserves routes, the combined address limit applies across every rule, and [] clears", async () => {
  const deps = makeDeps();
  const routes = Array.from({ length: MAX_NOTIFY_RECIPIENTS - 1 }, (_, i) => ({ when, recipients: [`team${i}@example.org`] }));
  const { definition } = await createFormDefinition({ deps, input }, { notify: { ...notify, routes } });
  const update = (patch: NotifyConfig) => updateFormDefinition({
    deps, input: { ...identity, formId: definition.id, patch: { notify: patch } },
  });
  const legacy = { enabled: false, recipients: ["new@example.org"] };
  assert.deepEqual((await update(legacy)).definition.notify, { ...legacy, routes });
  await assert.rejects(update({ ...notify, routes: [...routes, route] }), invalidRoute);
  assert.deepEqual((await update({ ...legacy, routes: [] })).definition.notify, { ...legacy, routes: [] });
});

test("memory storage isolates nested rule arrays and recipients on both writes and reads", async () => {
  const deps = makeDeps();
  const { definition } = await createFormDefinition({ deps, input }, { notify: structuredClone(notify) });
  const lookup = () => deps.repo.findById({ workspaceId: identity.workspaceId, id: definition.id });
  definition.notify.routes![0]!.when.rules[0]!.value = "Changed in request";
  const stored = await lookup();
  assert.deepEqual(stored?.notify, notify);
  stored!.notify.routes![0]!.recipients.push("other@example.org");
  assert.deepEqual((await lookup())?.notify, notify);
});

test("HTML routes are checked against the submitted names including when a name disappears", async () => {
  const deps = makeDeps();
  const authoring = createFormAuthoring({ permission: deps.permission });
  const { definition } = await createFormDefinition({
    deps, input: { ...input, fields: [], mode: "html", html: '<input name="topic"><button>Send</button>' },
  }, { authoring, notify });
  const patch = { mode: "html" as const, html: '<input name="subject"><button>Send</button>' };
  await assert.rejects(updateFormDefinition({
    deps, input: { ...identity, formId: definition.id, patch },
  }, { authoring }), invalidRoute);
  const updated = await updateFormDefinition({
    deps, input: { ...identity, formId: definition.id, patch: { ...patch, notify: { ...notify, routes: [] } } },
  }, { authoring });
  assert.deepEqual(updated.definition.fields.map(field => field.id), ["subject"]);
  assert.deepEqual(updated.definition.notify.routes, []);
});
