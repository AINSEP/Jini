import assert from "node:assert/strict";
import { test } from "vitest";
import { ToolInputError, type ToolExecutionContext, type ToolRegistration } from "@jini-ai/core";
import { executeCommand } from "../../core/index.js";
import { DELIVERY_STATUS_MAX_LIMIT } from "../delivery-status-limits.js";
import { FormDefinitionNotFoundError } from "../errors.js";
import { duplicateFormDefinition } from "../duplicate-form.js";
import { createFormAuthoring } from "../html/authoring-adapter.js";
import { formsAgentToolCatalog } from "../agent-tools.js";
import { createFormCollectionRegistry } from "../provider.js";
import type { FormsPackageToolDeps, FormsToolDeliveryStatusRow, FormsToolWriteDeps, FormsWriteOps } from "../tool-handlers.types.js";
import { buildFormsToolRegistrations, formsDerivedRisk } from "../tool-registrations.js";
import {
  type FormWriteServiceDeps,
  createFormDefinition,
  setFormDefinitionStatus,
  updateFormDefinition,
} from "../write-service.js";
import type { FieldDescriptor } from "../types.js";
import { InMemoryChangeSetRepo } from "./change-set.fixture.js";
import { InMemoryFormDefinitionRepo, InMemoryFormSubmissionRepo } from "./repo.fixture.js";

const WORKSPACE_ID = "ws-1";
const PRINCIPAL_ID = "principal-1";
const FIELDS: FieldDescriptor[] = [{ id: "email", type: "email", label: "Email", required: true }];
const TOOL_IDS = [
  "forms_list_providers",
  "forms_list_definitions",
  "forms_create_definition",
  "forms_update_definition",
  "forms_set_definition_status",
  "forms_list_submissions",
  "forms_get_submission",
  "forms_delivery_status",
  "forms_pull_submissions",
];

interface Fixture {
  deps: FormsPackageToolDeps;
  repo: InMemoryFormDefinitionRepo;
  submissions: InMemoryFormSubmissionRepo;
  allow: { value: boolean };
  writeCalls: string[];
  pulls: Array<{ workspaceId: string; targetId?: string }>;
}

/** The host's wrappers are faked as the package writes with the host's permission and reserved slugs bound. */
function makeWrites(writeCalls: string[]): FormsWriteOps {
  const bind = (deps: FormsToolWriteDeps): FormWriteServiceDeps => ({ ...deps, permission: "admin.forms.manage", reservedSlugs: new Set(["new"]) });
  return {
    create: ({ deps, input }) => { writeCalls.push("create"); return createFormDefinition({ deps: bind(deps), input }); },
    update: ({ deps, input }, optional = {}) => { writeCalls.push("update"); return updateFormDefinition({ deps: bind(deps), input }, optional); },
    setStatus: ({ deps, input }) => { writeCalls.push("setStatus"); return setFormDefinitionStatus({ deps: bind(deps), input }); },
  } as FormsWriteOps;
}

function makeFixture(): Fixture {
  let counter = 0;
  const repo = new InMemoryFormDefinitionRepo();
  const submissions = new InMemoryFormSubmissionRepo();
  const allow = { value: true };
  const writeCalls: string[] = [];
  const pulls: Fixture["pulls"] = [];
  const deps: FormsPackageToolDeps = {
    workspaceId: WORKSPACE_ID,
    executeCommand,
    clock: { nowMs: () => Date.parse("2026-11-18T00:00:00.000Z") },
    idGen: { newId: () => `id-${++counter}` },
    authorize: async () => (allow.value ? { allowed: true, reason: "matched" } : { allowed: false, reason: "insufficient_permission" }),
    changeSets: new InMemoryChangeSetRepo(),
    outbox: { enqueue: async () => {}, claimPending: async () => [], markDelivered: async () => {}, markFailed: async () => {} } as unknown as FormsPackageToolDeps["outbox"],
    formDefinitionRepo: repo,
    formSubmissionRepo: submissions,
    formWrites: makeWrites(writeCalls),
    slugPolicy: { slugify: (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""), maxAttempts: 20, reservedSlugs: new Set(["new"]) },
    deriveDuplicateName: async ({ sourceName }, { isTaken }) => {
      for (let suffix = 2; suffix < 50; suffix++) if (!(await isTaken({ candidate: `${sourceName} ${suffix}` }))) return `${sourceName} ${suffix}`;
      throw new Error("no free name");
    },
    formSubmissionsPull: { pull: async (required, optional = {}) => { pulls.push({ ...required, ...optional }); return { ran: true }; } },
  };
  return { deps, repo, submissions, allow, writeCalls, pulls };
}

function ctx(input: unknown): ToolExecutionContext {
  return { executionId: "exec-1", principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, input, signal: new AbortController().signal };
}

function caller(registrations: ToolRegistration[]) {
  return (id: string, input: unknown): Promise<unknown> => {
    const found = registrations.find((registration) => registration.descriptor.id === id);
    assert.ok(found, `expected '${id}' to be wired`);
    return Promise.resolve(found.handler(ctx(input)));
  };
}

function build(fixture: Fixture) {
  return caller(buildFormsToolRegistrations({ deps: fixture.deps }));
}

async function seedForm(fixture: Fixture): Promise<string> {
  const { definition } = await fixture.deps.formWrites.create({
    deps: { ...fixture.deps, repo: fixture.repo },
    input: { workspaceId: WORKSPACE_ID, actor: { id: PRINCIPAL_ID, kind: "user" }, name: "Contact", slug: "contact", fields: FIELDS },
  });
  fixture.writeCalls.length = 0;
  return definition.id;
}

test("the nine forms tools are wired in catalog order with their authored risk", () => {
  const registrations = buildFormsToolRegistrations({ deps: makeFixture().deps });
  assert.deepEqual(registrations.map((registration) => registration.descriptor.id), TOOL_IDS);
  assert.deepEqual(formsAgentToolCatalog.map((entry) => entry.name).sort(), [...TOOL_IDS].sort());
  assert.deepEqual([...formsDerivedRisk.keys()].sort(), [...TOOL_IDS].sort());
  assert.equal(formsDerivedRisk.get("forms_pull_submissions"), "mutates-durable-state");
  assert.equal(formsDerivedRisk.get("forms_delivery_status"), "none");
});

test("the update tool's published text names the host's read, or a neutral one, and never a placeholder or a tool id of its own", () => {
  const text = (hostReads?: { readRef: (required: { entity: string }) => string }) =>
    JSON.stringify(buildFormsToolRegistrations({ deps: makeFixture().deps }, { hostReads }).map((registration) => registration.descriptor));
  assert.ok(text({ readRef: ({ entity }) => `host_read.${entity}` }).includes("host_read.form_definition"));
  assert.ok(text().includes("the form definition read tool"));
  for (const published of [text(), text({ readRef: ({ entity }) => `host_read.${entity}` })]) {
    assert.ok(!published.includes("{{read:"));
    assert.ok(!published.includes("content_read"));
  }
});

test("every tool refuses a principal without the permission", async () => {
  const fixture = makeFixture();
  const formId = await seedForm(fixture);
  const call = build(fixture);
  fixture.allow.value = false;
  const inputs: Record<string, unknown> = {
    forms_list_providers: {},
    forms_list_definitions: {},
    forms_create_definition: { name: "N", slug: "n", fields: FIELDS },
    forms_update_definition: { formId, expectedVersion: 1, name: "N2" },
    forms_set_definition_status: { formId, status: "disabled" },
    forms_list_submissions: { formId },
    forms_get_submission: { formId, submissionId: "s-1" },
    forms_delivery_status: {},
    forms_pull_submissions: {},
  };
  for (const id of TOOL_IDS) {
    await assert.rejects(call(id, inputs[id]), /FORMS_FORBIDDEN: .*not authorized/, id);
  }
});

test("create, update and set-status go through the host's write wrappers and return the model-facing view", async () => {
  const fixture = makeFixture();
  const call = build(fixture);
  const created = (await call("forms_create_definition", { name: "Contact", slug: "contact", fields: FIELDS })) as { definition: Record<string, unknown> };
  assert.deepEqual(Object.keys(created.definition).sort(), ["fields", "id", "name", "notify", "slug", "status", "version"]);
  const formId = created.definition.id as string;
  const updated = (await call("forms_update_definition", { formId, expectedVersion: 1, name: "Contact us" })) as { definition: { name: string; version: number } };
  assert.equal(updated.definition.name, "Contact us");
  const disabled = (await call("forms_set_definition_status", { formId, status: "disabled" })) as { definition: { status: string } };
  assert.equal(disabled.definition.status, "disabled");
  assert.deepEqual(fixture.writeCalls, ["create", "update", "setStatus"]);
});

test("an update without the expected version, an empty patch and a bad status are refused with the schema", async () => {
  const fixture = makeFixture();
  const formId = await seedForm(fixture);
  const call = build(fixture);
  await assert.rejects(call("forms_update_definition", { formId, name: "N" }), (error: Error) => error instanceof ToolInputError && /expectedVersion/.test(error.message));
  await assert.rejects(call("forms_update_definition", { formId, expectedVersion: 1 }), /at least one of 'name', 'fields', or 'notify'/);
  await assert.rejects(call("forms_set_definition_status", { formId, status: "gone" }), /'status' must be exactly 'active' or 'disabled'/);
  assert.deepEqual(fixture.writeCalls, []);
});

test("list definitions drops the html body and reads the repo through the workspace", async () => {
  const fixture = makeFixture();
  await seedForm(fixture);
  const result = (await build(fixture)("forms_list_definitions", {})) as { definitions: Array<{ slug: string; html?: string }> };
  assert.deepEqual(result.definitions.map((definition) => definition.slug), ["contact"]);
  assert.equal("html" in result.definitions[0]!, false);
});

test("a submission read answers not-found for another form's submission and bounds the page limit", async () => {
  const fixture = makeFixture();
  const formId = await seedForm(fixture);
  await fixture.submissions.create({ id: "s-1", workspaceId: WORKSPACE_ID, formDefinitionId: "other-form", data: { email: "a@b.test" }, sourceIp: "127.0.0.1", submittedAt: "2026-11-18T00:00:00.000Z" } as never);
  const call = build(fixture);
  await assert.rejects(call("forms_get_submission", { formId, submissionId: "s-1" }), /submission 's-1' was not found/);
  await assert.rejects(call("forms_list_submissions", { formId: "missing" }), /FORMS_DEFINITION_NOT_FOUND/);
  await assert.rejects(call("forms_list_submissions", { formId, limit: 101 }), /'limit' must be an integer between 1 and 100/);
});

test("delivery status refuses a limit above the cap and reports when the port is absent", async () => {
  const fixture = makeFixture();
  const call = build(fixture);
  await assert.rejects(call("forms_delivery_status", {}), /Form delivery status is not available/);
  const row = { bindingId: "b1", adapterId: "a1", formId: "f1", submissionId: "s1", status: "pending", attempts: 0, nextRetryAt: null, errorCode: null, extra: "never reported" };
  fixture.deps.formDeliveryStatus = {
    forSubmission: async () => [row as unknown as FormsToolDeliveryStatusRow],
    recentUnfinished: async () => [],
  };
  await assert.rejects(call("forms_delivery_status", { limit: DELIVERY_STATUS_MAX_LIMIT + 1 }), new RegExp(`between 1 and ${DELIVERY_STATUS_MAX_LIMIT}`));
  const reported = (await call("forms_delivery_status", { submissionId: "s1" })) as { deliveries: Array<Record<string, unknown>> };
  assert.equal("extra" in reported.deliveries[0]!, false);
});

test("pull passes the workspace and the optional target to the host port, and reports a missing port", async () => {
  const fixture = makeFixture();
  const call = build(fixture);
  await call("forms_pull_submissions", { targetId: "t1" });
  await call("forms_pull_submissions", {});
  assert.deepEqual(fixture.pulls, [{ workspaceId: WORKSPACE_ID, targetId: "t1" }, { workspaceId: WORKSPACE_ID }]);
  delete fixture.deps.formSubmissionsPull;
  await assert.rejects(call("forms_pull_submissions", {}), /Pulling form submissions is not available/);
});

test("duplicating a form picks the next free name and slug, keeps a disabled source disabled and refuses a status override", async () => {
  const fixture = makeFixture();
  const formId = await seedForm(fixture);
  const input = (overrides: { title?: string; slug?: string; status?: string }) => ({ principalId: PRINCIPAL_ID, id: formId, overrides });
  const first = (await duplicateFormDefinition({ deps: fixture.deps, input: input({}) })) as { definition: { name: string; slug: string; status: string } };
  assert.deepEqual([first.definition.name, first.definition.slug, first.definition.status], ["Contact 2", "contact-2", "active"]);
  await fixture.deps.formWrites.setStatus({ deps: { ...fixture.deps, repo: fixture.repo }, input: { workspaceId: WORKSPACE_ID, actor: { id: PRINCIPAL_ID, kind: "user" }, formId, status: "disabled" } });
  const second = (await duplicateFormDefinition({ deps: fixture.deps, input: input({}) })) as { definition: { name: string; status: string } };
  assert.deepEqual([second.definition.name, second.definition.status], ["Contact 3", "disabled"]);
  await assert.rejects(duplicateFormDefinition({ deps: fixture.deps, input: input({ status: "draft" }) }), /does not support the 'status' override/);
  await assert.rejects(duplicateFormDefinition({ deps: fixture.deps, input: { ...input({}), id: "missing" } }), FormDefinitionNotFoundError);
});

test("duplicating HTML preserves its authored form and uses the explicit name and slug", async () => {
  const fixture = makeFixture();
  const html = '<label>Email <input type="email" name="email"></label><button>Join</button>';
  const authoring = createFormAuthoring({ permission: "admin.forms.manage" });
  const writes: FormsWriteOps = {
    ...fixture.deps.formWrites,
    create: ({ deps, input }) => createFormDefinition({
      deps: { ...deps, permission: "admin.forms.manage", reservedSlugs: new Set(["new"]) }, input,
    }, { authoring }),
  };
  const source = await writes.create({
    deps: { ...fixture.deps, repo: fixture.repo },
    input: { workspaceId: WORKSPACE_ID, actor: { id: PRINCIPAL_ID, kind: "user" }, name: "Signup", slug: "signup", fields: FIELDS, mode: "html", html },
  });
  const result = await duplicateFormDefinition({ deps: { ...fixture.deps, formWrites: writes }, input: {
    principalId: PRINCIPAL_ID, id: source.definition.id, overrides: { title: "Pilot signup", slug: "pilot-subscribe" },
  } }) as { definition: { id: string; name: string; slug: string } };
  assert.deepEqual([result.definition.name, result.definition.slug], ["Pilot signup", "pilot-subscribe"]);
  assert.notEqual(result.definition.id, source.definition.id);
  const stored = await fixture.repo.findById({ workspaceId: WORKSPACE_ID, id: result.definition.id }) as { mode?: string; html?: string } | null;
  assert.deepEqual({ mode: stored?.mode, html: stored?.html }, { mode: "html", html });
});

test("submission listing passes the validated cursor to the scoped repo and projects expired IPs", async () => {
  const fixture = makeFixture();
  const formId = await seedForm(fixture);
  const submittedAt = "2026-11-18T00:00:00.000Z";
  await fixture.submissions.create({ id: "s-1", workspaceId: WORKSPACE_ID, formDefinitionId: formId, data: { email: "first@example.test" }, sourceIp: null, submittedAt });
  await fixture.submissions.create({ id: "s-2", workspaceId: WORKSPACE_ID, formDefinitionId: formId, data: { email: "second@example.test" }, sourceIp: "203.0.113.4", submittedAt });
  const call = build(fixture);
  for (const limit of ["1", 1.5, 0, 101]) {
    await assert.rejects(call("forms_list_submissions", { formId, limit }), {
      name: "ToolInputError", message: "'limit' must be an integer between 1 and 100",
    });
  }
  const first = await call("forms_list_submissions", { formId, limit: 1 }) as { nextCursor: string };
  assert.deepEqual(first, { submissions: [{ id: "s-2", formDefinitionId: formId, data: { email: "second@example.test" }, sourceIp: "203.0.113.4", submittedAt }], nextCursor: "s-2" });
  assert.deepEqual(await call("forms_list_submissions", { formId, limit: 1, cursor: first.nextCursor }), {
    submissions: [{ id: "s-1", formDefinitionId: formId, data: { email: "first@example.test" }, sourceIp: "", submittedAt }], nextCursor: null,
  });
});

test("submission details preserve evidence and invalid classification but never reveal workspace internals", async () => {
  const fixture = makeFixture();
  const formId = await seedForm(fixture);
  const evidence = { version: 1 as const, schemaHash: "a".repeat(64), fields: FIELDS, consent: [], capturedAt: "2026-11-17", source: "native" as const };
  const validation = { status: "invalid" as const, fieldErrors: [] };
  const submission = { id: "s-1", formDefinitionId: formId, data: { email: "old" }, sourceIp: "203.0.113.4", submittedAt: "2026-11-18", evidence, validation };
  await fixture.submissions.create({ ...submission, workspaceId: WORKSPACE_ID });
  assert.deepEqual(await build(fixture)("forms_get_submission", { formId, submissionId: "s-1" }), { submission });
  await assert.rejects(build(fixture)("forms_get_submission", { formId, submissionId: "missing" }), { message: /submission 'missing' was not found/ });
});

test("recent delivery status uses the bounded workspace query and strips private row fields", async () => {
  const fixture = makeFixture();
  const calls: unknown[] = [];
  const row = { bindingId: "warehouse", adapterId: "sql", formId: "bookings", submissionId: "s-7",
    status: "failed" as const, attempts: 3, nextRetryAt: null, errorCode: "delivery-failed" as const };
  fixture.deps.formDeliveryStatus = {
    forSubmission: async () => { throw new Error("unexpected single submission query"); },
    recentUnfinished: async (required, options) => { calls.push([required, options]); return [{ ...row, internalError: "not for tool callers" }]; },
  };
  const call = build(fixture);
  for (const limit of ["1", 1.5, 0]) {
    await assert.rejects(call("forms_delivery_status", { limit }), {
      name: "ToolInputError", message: `'limit' must be an integer between 1 and ${DELIVERY_STATUS_MAX_LIMIT}`,
    });
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(await call("forms_delivery_status", {}), { deliveries: [row] });
  assert.deepEqual(await call("forms_delivery_status", { limit: 2 }), { deliveries: [row] });
  assert.deepEqual(calls, [[{ workspaceId: WORKSPACE_ID }, { limit: DELIVERY_STATUS_MAX_LIMIT }], [{ workspaceId: WORKSPACE_ID }, { limit: 2 }]]);
});

test("definition tools preserve supplied field, notification and provider patches in caller-visible and stored state", async () => {
  const fixture = makeFixture();
  const formId = await seedForm(fixture);
  const fields: FieldDescriptor[] = [...FIELDS, { id: "note", type: "textarea", label: "Note", required: false }];
  const notify = { enabled: true, recipients: ["ops@example.test"] };
  const provider = { id: "builtin", config: {} };
  const call = build(fixture);
  assert.deepEqual(await call("forms_update_definition", { formId, expectedVersion: 1, fields, notify, provider }), {
    definition: { id: formId, name: "Contact", slug: "contact", status: "active", version: 2, fields, notify, provider },
  });
  const stored = await fixture.repo.findById({ workspaceId: WORKSPACE_ID, id: formId });
  assert.deepEqual(stored?.fields, fields);
  assert.deepEqual(stored?.notify, notify);
  assert.equal(stored?.version, 2);
});

test("submission listing without a limit pages 50 at a time, and a plain submission read carries no evidence or validation keys", async () => {
  const fixture = makeFixture();
  const formId = await seedForm(fixture);
  const submittedAt = "2026-11-18T00:00:00.000Z";
  for (let index = 0; index < 51; index++) {
    await fixture.submissions.create({ id: `s-${String(index).padStart(2, "0")}`, workspaceId: WORKSPACE_ID, formDefinitionId: formId, data: { n: String(index) }, sourceIp: "198.51.100.7", submittedAt });
  }
  const call = build(fixture);
  const page = await call("forms_list_submissions", { formId }) as { submissions: unknown[]; nextCursor: string | null };
  assert.equal(page.submissions.length, 50);
  assert.notEqual(page.nextCursor, null);
  assert.deepEqual(await call("forms_get_submission", { formId, submissionId: "s-07" }), {
    submission: { id: "s-07", formDefinitionId: formId, data: { n: "7" }, sourceIp: "198.51.100.7", submittedAt },
  });
});

test("the providers tool and create both consult the host's collection registry when one is bound", async () => {
  const fixture = makeFixture();
  const providers = createFormCollectionRegistry({});
  providers.contribute({ pluginId: "test/collector", definition: { id: "collector", label: "Collector", provider: {
    describe: () => ({ label: "Collector", fields: [], answers: "Remote inbox", validation: "Remote validation", frameOrigins: [] }),
    plan: ({ config }) => ({ kind: "post", action: config.endpoint ?? "", external: true, capabilities: { answers: "external", validation: "external", spamProtection: "external" } }),
  } } });
  fixture.deps.formCollectionProviders = () => providers;
  const call = build(fixture);
  const listed = (await call("forms_list_providers", {})) as { providers: Array<{ id: string; available: boolean }> };
  assert.deepEqual(listed.providers.map((provider) => [provider.id, provider.available]), [["builtin", true], ["collector", true]]);
  await assert.rejects(
    call("forms_create_definition", { name: "Lost", slug: "lost", fields: FIELDS, provider: { id: "nowhere", config: {} } }),
    (error: Error) => error instanceof ToolInputError && error.message.startsWith("This form cannot send answers because its nowhere form provider is unavailable."),
  );
  assert.equal(await fixture.repo.findBySlug({ workspaceId: WORKSPACE_ID, slug: "lost" }), null);
  const provider = { id: "collector", config: { endpoint: "https://collector.example/in" } };
  const created = (await call("forms_create_definition", { name: "Remote", slug: "remote", fields: FIELDS, provider })) as { definition: { provider?: unknown } };
  assert.deepEqual(created.definition.provider, provider);
});

test("without a bound registry the providers tool lists only the built-in collector", async () => {
  const listed = (await build(makeFixture())("forms_list_providers", {})) as { providers: Array<{ id: string }> };
  assert.deepEqual(listed.providers.map((provider) => provider.id), ["builtin"]);
});

test('duplicating a provider-backed form preserves the public selection without sharing its configuration', async () => {
  const fixture = makeFixture();
  const provider = { id: 'builtin', config: { publicLabel: 'Contact' } };
  const created = await fixture.deps.formWrites.create({ deps: { ...fixture.deps, repo: fixture.repo }, input: {
    workspaceId: WORKSPACE_ID, actor: { id: PRINCIPAL_ID, kind: 'user' }, name: 'Contact', slug: 'contact', fields: FIELDS, provider,
  } });
  const copied = await duplicateFormDefinition({ deps: fixture.deps, input: { principalId: PRINCIPAL_ID, id: created.definition.id, overrides: {} } }) as { definition: { id: string; provider: typeof provider } };
  assert.deepEqual(copied.definition.provider, { id: 'builtin', config: { publicLabel: 'Contact' } });
  copied.definition.provider.config.publicLabel = 'Changed copy';
  const original = await fixture.repo.findById({ workspaceId: WORKSPACE_ID, id: created.definition.id }) as { provider?: typeof provider } | null;
  assert.deepEqual(original?.provider, { id: 'builtin', config: { publicLabel: 'Contact' } });
  const storedCopy = await fixture.repo.findById({ workspaceId: WORKSPACE_ID, id: copied.definition.id });
  assert.equal(storedCopy?.slug, 'contact-2');
});

test('a legacy HTML duplicate supplies empty markup to its writer and propagates a refusal without creating a copy', async () => {
  const fixture = makeFixture();
  const formId = await seedForm(fixture);
  const source = await fixture.repo.findById({ workspaceId: WORKSPACE_ID, id: formId });
  if (!source) throw new Error('source form missing');
  await fixture.repo.update({ ...source, mode: 'html' } as typeof source);
  const inputs: unknown[] = [];
  const refusal = new Error('HTML is required');
  const formWrites: FormsWriteOps = { ...fixture.deps.formWrites, create: async ({ input }) => { inputs.push(input); throw refusal; } };
  await assert.rejects(duplicateFormDefinition({ deps: { ...fixture.deps, formWrites }, input: { principalId: PRINCIPAL_ID, id: formId, overrides: { title: 'Legacy copy', slug: 'legacy-copy' } } }), error => error === refusal);
  assert.deepEqual(inputs, [{ workspaceId: WORKSPACE_ID, actor: { id: PRINCIPAL_ID, kind: 'agent' },
    name: 'Legacy copy', slug: 'legacy-copy', fields: FIELDS, mode: 'html', html: '', notify: source.notify,
  }]);
  assert.equal(await fixture.repo.findBySlug({ workspaceId: WORKSPACE_ID, slug: 'legacy-copy' }), null);
  assert.equal((await fixture.repo.list({ workspaceId: WORKSPACE_ID })).length, 1);
});

test("create without a fields array falls back to an empty list and is refused by field validation, writing nothing", async () => {
  const fixture = makeFixture();
  await assert.rejects(
    build(fixture)("forms_create_definition", { name: "Empty", slug: "empty", fields: "not-a-list" }),
    (error: Error) => error instanceof ToolInputError && error.message.startsWith("one or more field descriptors are invalid."),
  );
  assert.equal(await fixture.repo.findBySlug({ workspaceId: WORKSPACE_ID, slug: "empty" }), null);
});

test("list definitions keeps an HTML form's authoring mode but drops its stored html body", async () => {
  const fixture = makeFixture();
  const formId = await seedForm(fixture);
  const stored = await fixture.repo.findById({ workspaceId: WORKSPACE_ID, id: formId });
  assert.ok(stored);
  await fixture.repo.update({ ...stored, mode: "html", html: "<form><input name=\"email\"></form>" } as typeof stored);
  const result = (await build(fixture)("forms_list_definitions", {})) as { definitions: Array<Record<string, unknown>> };
  assert.equal(result.definitions[0]?.mode, "html");
  assert.equal("html" in result.definitions[0]!, false);
});
