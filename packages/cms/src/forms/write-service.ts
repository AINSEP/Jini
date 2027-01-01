/**
 * @file `write-service.ts` — the admin-CRUD write chokepoint.
 *
 * Purpose:
 * `createFormDefinition`/`updateFormDefinition`/`setFormDefinitionStatus`, each wrapping the
 * existing core/commands `executeCommand` gateway (mirrors `posts/create.ts`'s pattern — the
 * gateway captures the auditable change-set record, authorizes `admin.forms.manage`, and enqueues
 * `change-set.applied` onto the outbox). Never exposes a delete: a form definition is removed
 * permanently only by a Trash purge (owner ruling 2026-09-21, superseding the original INV-08
 * "never deleted" wording) — the repo port itself has no delete method for this file to call.
 *
 * Slug-uniqueness relies on the DB unique index (`db/schema.sqlite.ts`), not an app-level check
 * (behavior.spec.md §6.1) — `repo.memory.ts`/`repo.ts` both map a conflicting insert to
 * `FormSlugConflictError`, which this file lets propagate unchanged out of `mutation.execute()`.
 */
import { nowIso as kernelNowIso } from "@jini-ai/core/primitives";
/** Audited definition writes through the CMS command gateway. Host permissions and reserved slugs are explicit policies; notify, idempotency and optional outbox wiring live in the second argument. */
import type { ChangeSetRepoPort, AuthorizeFn, CommandActor } from "@jini-ai/core/contracts/events";
import type { Clock, IdGenerator, UUID } from "@jini-ai/core/primitives";
import { FormDefinitionNotFoundError, FormFieldValidationError } from "./errors.js";
import { validateFieldDescriptors } from "./forms.js";
import type { FormAuthoringPort, FormCommandExecutorPort, FormDefinitionRepoPort } from "./ports.js";
import type {
  FieldDescriptor,
  FormDefinitionRecord,
  FormDefinitionStatus,
  NotifyConfig,
} from "./types.js";

import { resolveFormCollectionPlan, validateFormProviderSelection, type FormCollectionRegistry } from "../core/form-collection.js";
import type { FormAuthoring, HtmlFormDefinitionRecord } from "./fields-json.js";

export interface FormWriteServiceDeps {
  /** Current host registry; selected providers validate their public settings before a write. */
  formCollectionProviders?: () => FormCollectionRegistry;
  /** Host-bound audited command gateway; no runtime CMS implementation is imported. */
  executeCommand: FormCommandExecutorPort;
  repo: FormDefinitionRepoPort;
  clock: Clock;
  idGen: IdGenerator;
  changeSets: ChangeSetRepoPort;
  permission: string;
  reservedSlugs: ReadonlySet<string>;
  authorize: AuthorizeFn;
}

/** Supplies the common gateway dependencies for a form-definition command. */
function formCommandDeps(
  { deps }: { deps: FormWriteServiceDeps },
  { outbox }: { outbox?: FormWriteOptional["outbox"] } = {},
) {
  return { clock: deps.clock, idGen: deps.idGen, changeSets: deps.changeSets, outbox, authorize: deps.authorize };
}

/** Loads a live definition or raises the form service's existing not-found error. */
async function requireFormDefinition(
  { repo, workspaceId, formId }: { repo: FormDefinitionRepoPort; workspaceId: UUID; formId: UUID },
  _optional: Record<string, never> = {},
): Promise<FormDefinitionRecord> {
  const existing = await repo.findById({ workspaceId, id: formId });
  if (!existing) throw new FormDefinitionNotFoundError({ message: `form definition '${formId}' was not found` });
  return existing;
}

// Export validation bounds so host tool schemas can share them rather than drift from the service.
export const MAX_NOTIFY_RECIPIENTS = 10;
const EMAIL_PATTERN = /^[^\s@]+@([^\s@]+)$/;
export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MIN_NAME_LENGTH = 1;
export const MAX_NAME_LENGTH = 200;

/** Every single-field refusal keeps the same domain error and structured field detail. */
function rejectDefinitionField(
  { field, message }: { field: string; message: string },
  { reason = message }: { reason?: string } = {},
): never {
  throw new FormFieldValidationError({ message, fieldErrors: [{ field, reason }] });
}

const ROUTE_OPS: ReadonlySet<string> = new Set(["equals", "notEquals", "empty", "notEmpty"]);
type NotifyRoute = NonNullable<NotifyConfig["routes"]>[number];

function validAddress(recipient: unknown): boolean {
  if (typeof recipient !== "string") return false;
  const address = EMAIL_PATTERN.exec(recipient);
  return Boolean(address && address[1]!.slice(1, -1).includes("."));
}

function rejectRoute(message: string): never {
  return rejectDefinitionField({ field: "notify.routes", message });
}

function validateConditions(when: NotifyRoute["when"], ids: ReadonlySet<string>): void {
  if (when?.match !== "all" || !Array.isArray(when.rules) || !when.rules.length) {
    rejectRoute("Each route must require all conditions and contain at least one");
  }
  for (const rule of when.rules) {
    if (!ids.has(rule?.field) || !ROUTE_OPS.has(rule.op) || typeof rule.value !== "string") {
      rejectRoute("Each condition must name a form field, a supported operator and a string value");
    }
  }
}

function validateRoutes({ routes, recipients }: NotifyConfig, fields: FieldDescriptor[]): void {
  if (routes === undefined) return;
  if (!Array.isArray(routes)) rejectRoute("notify.routes must be an array");
  const ids = new Set(fields.map(field => field.id));
  let count = recipients.length;
  for (const route of routes) {
    if (!Array.isArray(route?.recipients) || !route.recipients.length || !route.recipients.every(validAddress)) {
      rejectRoute("Each route must have valid email recipients");
    }
    validateConditions(route.when, ids);
    count += route.recipients.length;
    if (count > MAX_NOTIFY_RECIPIENTS) {
      rejectRoute(`Default and routed addresses together may not exceed ${MAX_NOTIFY_RECIPIENTS} recipients`);
    }
  }
}

function validateNotify({ notify, fields }: { notify: NotifyConfig | undefined; fields: FieldDescriptor[] }, _optional = {}): NotifyConfig {
  const resolved = notify ?? { enabled: false, recipients: [] };
  if (!Array.isArray(resolved.recipients)) {
    rejectDefinitionField({ field: "notify.recipients", message: "notify.recipients must be an array" }, { reason: "must be an array" });
  }
  if (typeof resolved.enabled !== "boolean") {
    rejectDefinitionField({ field: "notify.enabled", message: "notify.enabled must be a boolean" }, { reason: "must be a boolean" });
  }
  if (resolved.recipients.length > MAX_NOTIFY_RECIPIENTS) {
    rejectDefinitionField({ field: "notify.recipients", message: `notify.recipients may not exceed ${MAX_NOTIFY_RECIPIENTS} addresses` }, { reason: `at most ${MAX_NOTIFY_RECIPIENTS} recipients are allowed` });
  }
  for (const recipient of resolved.recipients) {
    if (!validAddress(recipient)) {
      rejectDefinitionField({ field: "notify.recipients", message: `'${recipient}' is not a valid email address` });
    }
  }
  validateRoutes(resolved, fields);
  return resolved;
}

function validateNameAndSlug({ name, slug, reservedSlugs }: { name: string; slug: string; reservedSlugs: ReadonlySet<string> }, _optional = {}): void {
  if (name.length < MIN_NAME_LENGTH || name.length > MAX_NAME_LENGTH) {
    rejectDefinitionField({ field: "name", message: `name must be ${MIN_NAME_LENGTH}-${MAX_NAME_LENGTH} characters` }, { reason: `must be ${MIN_NAME_LENGTH}-${MAX_NAME_LENGTH} characters` });
  }
  if (!SLUG_PATTERN.test(slug)) {
    rejectDefinitionField({ field: "slug", message: "slug must match ^[a-z0-9][a-z0-9-]{0,63}$" }, { reason: "must match ^[a-z0-9][a-z0-9-]{0,63}$" });
  }
  if (reservedSlugs.has(slug)) {
    rejectDefinitionField({ field: "slug", message: `slug '${slug}' is reserved` }, { reason: `'${slug}' is reserved by the host` });
  }
}

function assertValidFields(fields: FieldDescriptor[]): void {
  const validation = validateFieldDescriptors({ fields });
  if (!validation.valid) {
    throw new FormFieldValidationError({ message: "one or more field descriptors are invalid", fieldErrors: validation.fieldErrors });
  }
}

export interface CreateFormDefinitionRequired {
  deps: FormWriteServiceDeps;
  input: {
    workspaceId: UUID;
    actor: CommandActor;
    name: string;
    slug: string;
    fields: FieldDescriptor[];
  } & FormAuthoring;
}

function newFormDefinition(
  { input }: Pick<CreateFormDefinitionRequired, 'input'>,
  { definitionId, notify, now }: { definitionId: UUID; notify: NotifyConfig; now: string },
): HtmlFormDefinitionRecord {
  return {
    id: definitionId,
    workspaceId: input.workspaceId,
    name: input.name,
    slug: input.slug,
    fields: input.fields,
    ...(input.provider ? { provider: input.provider } : {}),
    notify,
    status: "active",
    createdAt: now,
    updatedAt: now,
    // Start the optimistic-concurrency version at 1 for the trash compare-and-set lifecycle.
    version: 1,
  };
}

/**
 * All definition writes pass through the injected command gateway for authorization, audit
 * capture and optional change-set event enqueue. There is no delete here: permanent removal
 * belongs to a separate trash purge, and the definition repository exposes no delete method.
 * Slug uniqueness is enforced by the repository's unique index, avoiding a racy pre-insert check;
 * repository slug-conflict errors propagate unchanged from the mutation.
 */
export async function createFormDefinition(
  required: CreateFormDefinitionRequired,
  optional: CreateFormDefinitionOptional = {}
): Promise<{ definition: FormDefinitionRecord }> {
  let { deps, input } = required;
  if (optional.authoring) {
    const authored = await optional.authoring.prepare({ deps, input });
    if (authored) {
      deps = { ...deps, repo: optional.authoring.with({ repo: deps.repo, authoring: authored }) };
      input = { ...input, ...(authored.fields ? { fields: authored.fields } : {}) };
    }
  }
  validateNameAndSlug({ name: input.name, slug: input.slug, reservedSlugs: deps.reservedSlugs });
  assertValidFields(input.fields);
  const notify = validateNotify({ notify: optional.notify, fields: input.fields });
  assertProvider({ provider: input.provider, slug: input.slug, providers: deps.formCollectionProviders?.() });

  const definitionId = deps.idGen.newId();

  const { result } = await deps.executeCommand({
    deps: formCommandDeps({ deps }, { outbox: optional.outbox }),
    command: {
      workspaceId: input.workspaceId,
      actor: input.actor,
      summary: `Create form definition '${input.slug}'`,
      idempotencyKey: optional.idempotencyKey,
      permission: deps.permission,
    },
    mutation: {
      entityType: "form_definition",
      entityId: definitionId,
      operation: "create",
      captureInverse: async () => null,
      execute: async () => {
        const now = kernelNowIso({ clock: deps.clock });
        const definition = newFormDefinition({ input }, { definitionId, notify, now });
        await deps.repo.create(definition);
        return { definition };
      },
    },
  });

  return result;
}

export interface UpdateFormDefinitionRequired {
  deps: FormWriteServiceDeps;
  input: {
    workspaceId: UUID;
    actor: CommandActor;
    formId: UUID;

    // Accept a supplied slug for compatibility but ignore it: updates never rename stored slugs.
    patch: {
      name?: string;
      fields?: FieldDescriptor[];
      notify?: NotifyConfig;
      slug?: string;
    } & FormAuthoring;
  };
}

function updatedFormFields(existing: FormDefinitionRecord, patch: UpdateFormDefinitionRequired['input']['patch']): FieldDescriptor[] {
  let fields = existing.fields;
  if (patch.fields !== undefined) {
    assertValidFields(patch.fields);
    const existingIds = new Set(existing.fields.map((f) => f.id));
    const newIds = new Set(patch.fields.map((f) => f.id));
    const missing = [...existingIds].filter((id) => !newIds.has(id));
    if (missing.length > 0) {
      throw new FormFieldValidationError({ message: `patch omits existing field id(s): ${missing.join(", ")} (behavior.spec.md §1.2)`, fieldErrors: missing.map((id) => ({ field: id, reason: "existing field ids cannot be removed" })) });
    }
    fields = patch.fields;
  }

  return fields;
}

/** Runs either edit under the gateway's authorization and transaction, before reading the row. */
async function saveFormDefinitionUpdate(
  { deps, input, summary, edit }: {
    deps: FormWriteServiceDeps;
    input: SetFormDefinitionStatusRequired["input"] | UpdateFormDefinitionRequired["input"];
    summary: string;
    edit: (required: { existing: FormDefinitionRecord }) => { definition: HtmlFormDefinitionRecord; expectedVersion: number };
  },
  optional: FormWriteOptional = {},
): Promise<{ definition: FormDefinitionRecord }> {
  const { result } = await deps.executeCommand({
    deps: formCommandDeps({ deps }, { outbox: optional.outbox }),
    command: {
      workspaceId: input.workspaceId, actor: input.actor, summary,
      idempotencyKey: optional.idempotencyKey, permission: deps.permission,
    },
    mutation: {
      entityType: "form_definition", entityId: input.formId, operation: "update",
      captureInverse: async () => null,
      execute: async () => {
        const existing = await requireFormDefinition({ repo: deps.repo, workspaceId: input.workspaceId, formId: input.formId });
        const edited = edit({ existing });
        const definition: HtmlFormDefinitionRecord = {
          ...edited.definition, updatedAt: kernelNowIso({ clock: deps.clock }), version: existing.version + 1,
        };
        // Editors supply their basis; status flips and legacy edits compare against this read.
        await deps.repo.update(definition, { expectedVersion: edited.expectedVersion });
        return { definition };
      },
    },
  });
  return result;
}

function updatedNotify(existing: NotifyConfig, patch: UpdateFormDefinitionRequired["input"]["patch"], fields: FieldDescriptor[]): NotifyConfig {
  if (!patch.notify && !patch.fields) return existing;
  // Clients predating routing send only enabled and recipients. Only an explicit [] clears routes.
  const notify = patch.notify ?? existing;
  if (notify.routes === undefined && existing.routes !== undefined) {
    return validateNotify({ notify: { ...notify, routes: existing.routes }, fields });
  }
  return validateNotify({ notify, fields });
}

export async function updateFormDefinition(
  required: UpdateFormDefinitionRequired,
  optional: UpdateFormDefinitionOptional = {}
): Promise<{ definition: FormDefinitionRecord }> {
  if (optional.authoring) return updateAuthoredFormDefinition(required, optional);
  const { deps, input } = required;
  return saveFormDefinitionUpdate({
    deps, input, summary: `Update form definition '${input.formId}'`,
    edit: ({ existing }) => {
      const name = input.patch.name !== undefined ? input.patch.name : existing.name;
      if (input.patch.name !== undefined) validateNameAndSlug({ name, slug: existing.slug, reservedSlugs: deps.reservedSlugs });
      const fields = updatedFormFields(existing, input.patch);
      const notify = updatedNotify(existing.notify, input.patch, fields);
      assertProvider({ provider: input.patch.provider, stored: (existing as HtmlFormDefinitionRecord).provider, slug: existing.slug, providers: deps.formCollectionProviders?.() });
      return {
        definition: { ...existing, name, fields, ...(input.patch.provider ? { provider: input.patch.provider } : {}), notify, slug: existing.slug },
        expectedVersion: optional.expectedVersion ?? existing.version,
      };
    },
  }, optional);
}

export interface SetFormDefinitionStatusRequired {
  deps: FormWriteServiceDeps;
  input: {
    workspaceId: UUID;
    actor: CommandActor;
    formId: UUID;
    status: FormDefinitionStatus;
  };
}

/** Status changes preserve the row; deletion requires the separate trash lifecycle. */
export async function setFormDefinitionStatus(
  required: SetFormDefinitionStatusRequired,
  optional: SetFormDefinitionStatusOptional = {}
): Promise<{ definition: FormDefinitionRecord }> {
  const { deps, input } = required;
  return saveFormDefinitionUpdate({
    deps, input, summary: `Set form definition '${input.formId}' status to '${input.status}'`,
    edit: ({ existing }) => ({ definition: { ...existing, status: input.status }, expectedVersion: optional.expectedVersion ?? existing.version }),
  }, optional);
}

export interface FormWriteOptional {
  idempotencyKey?: string;
  outbox?: import("@jini-ai/core/contracts/events").OutboxPort | undefined;
}
export interface CreateFormDefinitionOptional extends FormWriteOptional { notify?: NotifyConfig | undefined; authoring?: FormAuthoringPort; }
export interface SetFormDefinitionStatusOptional extends FormWriteOptional { expectedVersion?: number; }
export interface UpdateFormDefinitionOptional extends FormWriteOptional { authoring?: FormAuthoringPort; expectedVersion?: number; }

/** Authoring pre-reads are authorized once; the audited gateway replays that decision.
 * @complexity O(f + h) authoring/validation, with fixed-count repository and command calls. */
async function updateAuthoredFormDefinition(
  { deps, input }: UpdateFormDefinitionRequired,
  optional: UpdateFormDefinitionOptional,
): Promise<{ definition: FormDefinitionRecord }> {
  // Authorize BEFORE the authoring pre-read below, so a denied caller is refused before any
  // lookup and the refusal never discloses whether the form exists (5e9f338f6 put the read
  // first). The gateway then replays this one decision instead of evaluating a second time —
   // "one evaluator". Its only authorize() caller is executeCommand's single gate,
  // pinned to FORMS_PERMISSION by packageDeps; prepareFormAuthoring keeps the real authorize.
  const decision = await deps.authorize({
    principalId: input.actor.id,
    permission: deps.permission,
    workspaceId: input.workspaceId,
    entityType: "form_definition",
    entityId: input.formId,
  });
  const gatewayDeps = { ...deps, authorize: async () => decision };
  const { mode, html, ...builderPatch } = input.patch;
  const { authoring, ...writeOptions } = optional;
  // Denied: skip the pre-read entirely; the gateway throws its own ForbiddenError.
  if (!decision.allowed) {
    return updateFormDefinition({ deps: gatewayDeps, input: { ...input, patch: builderPatch } }, writeOptions);
  }
  const existing = await deps.repo.findById({ workspaceId: input.workspaceId, id: input.formId }) as HtmlFormDefinitionRecord | null;
  const authored = await authoring!.prepare({
    deps, input: { workspaceId: input.workspaceId, actor: input.actor, ...input.patch }, ...(existing ? { existing } : {}),
  });
  const boundDeps = authored ? {
    ...gatewayDeps,
    repo: authoring!.with({ repo: deps.repo, authoring: authored }, { replaceFields: authored.mode === "html" || (existing?.mode === "html" && input.patch.fields !== undefined) }),
  } : gatewayDeps;
  return updateFormDefinition({
    deps: boundDeps, input: { ...input, patch: { ...builderPatch, ...(authored?.fields ? { fields: authored.fields } : {}) } },
  }, writeOptions);
}

/** Same provider and public settings, whatever order a client lists them in.
 * @complexity O(c log c) for c bounded configuration keys. */
function sameProviderSelection(left: NonNullable<FormAuthoring["provider"]>, right: FormAuthoring["provider"]): boolean {
  if (!right || left.id !== right.id) return false;
  const settings = (config: Record<string, string>) => JSON.stringify(Object.entries(config).sort(([a], [b]) => a.localeCompare(b)));
  return settings(left.config) === settings(right.config);
}

/** Convert public settings and provider-plan faults into the field-error contract before persistence.
 * The plan is asked only for a new or changed selection: an unrelated edit must save while the stored
 * provider is off or failing, and the editor and the public form each say so.
 * @complexity O(c log c) for bounded configuration bytes plus the provider's pure plan; no I/O. */
function assertProvider({ provider, stored, slug, providers }: { provider: FormAuthoring["provider"]; stored?: FormAuthoring["provider"]; slug: string; providers: FormCollectionRegistry | undefined }, _optional = {}): void {
  if (provider === undefined) return;
  try { validateFormProviderSelection({ selection: provider }); }
  catch (error) { rejectDefinitionField({ field: "provider", message: error instanceof Error ? error.message : "Invalid form provider" }, { reason: "must contain only public form configuration" }); }
  if (!providers || sameProviderSelection(provider, stored)) return;
  const plan = resolveFormCollectionPlan({ definition: { slug, provider }, providers });
  if (plan.kind === 'unavailable') rejectDefinitionField({ field: "provider", message: plan.message });
}
