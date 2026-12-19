/**
 * @file The Forms agent-tool catalog, instantiating the
 * naming/callability convention for this domain — the same shape
 * `Jini packages/cms/src/content-types/agent-tools.ts` uses, including its `inputSchema` contract.
 *
 * Purpose:
 * A static, in-process catalog describing every agent-callable tool this domain exposes and the
 * permission each carries. Every entry maps 1:1 onto a real exported function of
 * `forms/write-service.ts` — this catalog never names an operation the domain cannot perform.
 *
 * Deliberate absences (the point of a catalog, not an oversight):
 * - There is NO `forms_delete_definition`, and no description here may imply one. A form
 *   definition is removed permanently only by a Trash purge under the owner's policy, never
 *   through this catalog's tools, and
 *   `FormDefinitionRepoPort` enforces that structurally by exposing no `delete` method at all.
 *   "Delete this form" must therefore route an agent to `forms_set_definition_status` (to disable
 *   it) or to the Trash's own tools — never to a lever that does not exist here. This mirrors
 *   the recovery tools' identical discipline around `backup_confirm_restore`.
 * - Submissions carry a separate permission tier (`admin.forms.submissions.*`) that does not go
 *   through `write-service.ts` — the host's admin submission routes gate
 *   directly, the same split `comments/agent-tools.ts` makes for its read tools. Read access
 *   (`forms_list_submissions`/`forms_get_submission`) IS wired below: a `FormSubmissionRecord` is
 *   `{id, formDefinitionId, data, sourceIp, submittedAt}` (`types.ts`) — the same visitor-typed
 *   field values plus one raw request IP the human admin submissions screen already displays, no
 *   payment or credential material of any kind, so listing/reading what a human operator can
 *   already see through the same permission is not a new exposure. There is deliberately NO
 *   `forms_delete_submission`: unlike a form definition (which only ever gets soft-retired) a
 *   submission's delete is genuinely irreversible and, unlike `identity_role_delete`/
 *   `identity_policy_delete`, carries no "still referenced, so refuse" guard at all — nothing stops
 *   a single call from permanently destroying a visitor's data with no way back. That asymmetry
 *   (reversible read vs. unconditional permanent write) is exactly the read/write split this pass's
 *   directive asks for; delete stays human-UI-only. (Since trash T4, `trash_item` can move a
 *   submission to the Trash, restorable for 60 days; that is not a permanent delete, and
 *   `forms_list_submissions`' description points the model there.)
 *
 * How it relates to the project:
 * the host's tool assembly maps these entries into `@jini-ai/core` `ToolRegistration`s;
 * the tool filter consumes the catalog to decide which names a session may see. Actual
 * enforcement is `executeCommand`'s `authorize()` inside each write-service function —
 * this module declares shape only and performs no I/O.
 *
 * Architectural role:
 * `forms` domain declaration. Imports only the constants its own domain already enforces, so the
 * published JSON Schemas cannot drift from the validators. Deliberately does NOT import
 * `./manifest` (ADR-PIPE-010 Enforcement: the manifest is read BY activation code, never BY domain
 * code) — the field-type list is taken from `@jini-ai/cms/forms`, which now owns the validators
 * and their rationale.
 */

import { defineTool } from "@jini-ai/core";
import type { AgentToolDefinition as SharedAgentToolDefinition } from "@jini-ai/core";
import { ATTRIBUTE_NAME_PATTERN, FIELD_ID_PATTERN, FIELD_TYPES, MAX_ATTRIBUTES_PER_FIELD, MAX_ATTRIBUTE_VALUE_LENGTH, MAX_CLASS_NAME_LENGTH, MAX_FIELDS, MAX_LABEL_LENGTH, MAX_MAX_LENGTH, MIN_MAX_LENGTH } from "./forms.js";
import { MAX_FORM_FILE_BYTES } from "./field-registry.js";
import { DELIVERY_STATUS_MAX_LIMIT, SUBMISSIONS_MIN_LIMIT, SUBMISSIONS_MAX_LIMIT, SUBMISSIONS_DEFAULT_LIMIT } from "./delivery-status-limits.js";
import { MAX_NAME_LENGTH, MAX_NOTIFY_RECIPIENTS, SLUG_PATTERN } from "./write-service.js";

const FORMS_MANAGE_PERMISSION = "admin.forms.manage" as const;

export type AgentToolSideEffect = Exclude<SharedAgentToolDefinition["sideEffects"], "deletes-durable-state">;

/**
 * JSON Schema for this tool's `input`, published to the model via `ToolDescriptor.inputSchema`
 * (the host's tool assembly, which refuses to wire any tool lacking one). Structurally
 * identical to the content-types catalog's field of the same name.
 */
export type AgentToolDefinition = SharedAgentToolDefinition & { sideEffects: AgentToolSideEffect };

/** One entry of a `fields` array, as published to the model. Mirrors what `forms.ts`'s `validateFieldDescriptors` enforces. */
const FIELD_DESCRIPTOR_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["id", "label", "type", "required"],
  properties: {
    id: {
      type: "string",
      pattern: FIELD_ID_PATTERN.source,
      description: "Stable field id. Lowercase letters, digits and underscores; must start with a letter. Ids are permanent — an existing id can never be removed by an update.",
    },
    label: { type: "string", minLength: 1, maxLength: MAX_LABEL_LENGTH, description: "Human-readable label shown above the input." },
    type: {
      type: "string",
      enum: [...FIELD_TYPES],
      description: "A registered native field type. Use select for a dropdown; multi-select, radio and checkbox-group require options. Phone renders type=tel, datetime renders datetime-local, toggle renders an accessible switch.",
    },
    required: { type: "boolean", description: "Whether the visitor must fill this field in. Must be a real boolean, not a string. Required checkbox/toggle consent must be checked." },
    name: { type: "string", pattern: FIELD_ID_PATTERN.source, description: "Optional native input name; must equal id to preserve stored submission keys." },
    placeholder: { type: "string", maxLength: 500 },
    helpText: { type: "string", maxLength: 500, description: "Accessible help shown with the field." },
    default: { oneOf: [{ type: "string" }, { type: "number" }, { type: "boolean" }, { type: "array", maxItems: 100, items: { type: "string" } }], description: "Initial control value, checked state, or selected option values. Must satisfy this field's rules; forbidden for files." },
    options: { type: "array", minItems: 1, maxItems: 100, items: { type: "object", additionalProperties: false, required: ["value", "label"], properties: { value: { type: "string", minLength: 1, maxLength: 200, description: "The saved value for this choice." }, label: { type: "string", minLength: 1, maxLength: 200, description: "The label shown to the visitor." } } }, description: "Required for select, multi-select, radio, checkbox-group. Values must be unique; submissions reject values outside this list." },
    minLength: { type: "integer", minimum: 0, maximum: MAX_MAX_LENGTH },
    pattern: { type: "string", maxLength: 300, description: "Full-match text validation. Safe subset: literals, character classes, anchors and one repetition; groups, alternation and backreferences are rejected." },
    min: { type: ["number", "string"], description: "Numeric lower bound, or ISO native date/time lower bound." },
    max: { type: ["number", "string"], description: "Numeric upper bound, or ISO native date/time upper bound." },
    step: { type: "number", exclusiveMinimum: 0, description: "Numeric increment for number/range. Defaults to 1." },
    accept: { type: "array", minItems: 1, maxItems: 20, items: { type: "string" }, description: "Safe MIME types or image/*, video/*, */*. Omitted means any recognized safe file: PNG/JPEG/GIF/WebP/AVIF, MP4/WebM, PDF. Executables, scripts, markup and archives are always refused." },
    maxFileSize: { type: "integer", minimum: 1, maximum: MAX_FORM_FILE_BYTES, description: "File size limit in bytes, capped at 10 MiB. All uploads in one multipart POST must fit 12 MiB." },
    checkboxValue: { type: "string", description: "Optional authored checkbox wire value; every other submitted string is rejected." },
    maxLength: {
      type: ["integer", "null"],
      minimum: MIN_MAX_LENGTH,
      maximum: MAX_MAX_LENGTH,
      description: `Optional per-field character cap (${MIN_MAX_LENGTH}-${MAX_MAX_LENGTH}). Only supported on text, textarea, email, phone, url and hidden fields.`,
    },
    className: {
      type: "string",
      maxLength: MAX_CLASS_NAME_LENGTH,
      description:
        "Optional CSS class names applied verbatim to the rendered input element (e.g. Tailwind utility classes like 'md:col-span-2 w-1/2'). Any string is accepted — classes are escaped, not sanitized or restricted to a vocabulary.",
    },
    attributes: {
      type: "object",
      maxProperties: MAX_ATTRIBUTES_PER_FIELD,
      propertyNames: { pattern: ATTRIBUTE_NAME_PATTERN.source },
      additionalProperties: { type: "string", maxLength: MAX_ATTRIBUTE_VALUE_LENGTH },
      description:
        "Optional extra HTML attributes applied to the rendered input element. Attribute NAMES are strictly allowlisted — 'aria-*', 'data-*', 'placeholder', 'autocomplete', 'inputmode', 'pattern', 'title', 'min', 'max', 'step', 'minlength', 'spellcheck', 'readonly'. Anything else, including any 'on*' event handler, 'style', 'formaction', 'href', 'src', 'srcdoc', 'id', 'name', or 'type', is rejected — the call fails rather than silently dropping it. Values are plain strings.",
    },
  },
} as const;

/** The `fields` property shared by create and update. */
const FIELDS_SCHEMA = {
  type: "array",
  minItems: 1,
  maxItems: MAX_FIELDS,
  items: FIELD_DESCRIPTOR_SCHEMA,
  description: `The COMPLETE field list (1-${MAX_FIELDS} fields). Both tools that accept it replace the whole list, so it must include every field the form keeps — but note that unlike a content type, an EXISTING field id may never be dropped; omitting one is rejected rather than deleting it.`,
} as const;

/** The `notify` property shared by create and update. */
const NOTIFY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["enabled", "recipients"],
  properties: {
    enabled: { type: "boolean", description: "Whether to email recipients on each submission." },
    recipients: {
      type: "array",
      maxItems: MAX_NOTIFY_RECIPIENTS,
      items: { type: "string", description: "A valid email address." },
      description: `Up to ${MAX_NOTIFY_RECIPIENTS} email addresses. Each must be a valid address or the whole call is rejected.`,
    },
  },
} as const;

const FORM_ID_SCHEMA = {
  type: "string",
  description: "The form definition's id, as returned by a create call. This is the opaque id, NOT the slug.",
} as const;

const SUBMISSION_ID_SCHEMA = {
  type: "string",
  description: "The submission's id, as returned by forms_list_submissions.",
} as const;

/** The form-definition read's input — it takes no arguments at all, matching how the host's identity-user, identity-role and menu
 * reads are this codebase's convention for a small, bounded catalog: one unfiltered list IS the domain's "search", not a separate capability. */
const NO_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [],
  properties: {},
} as const;

/**
 * Forms' fixed agent-tool catalog: the three `write-service.ts` operations plus the two read-only
 * submission tools.
 *
 * The three definition tools are gated on `admin.forms.manage`, which is what each `executeCommand`
 * call in `write-service.ts` actually passes to `authorize()`. Forms declares no separate read
 * capability for definitions (the human
 * `list.ts`/`get-by-id.ts` routes already authorize reads against `admin.forms.manage`), so nothing
 * here invents an `admin.forms.read` that no policy would ever grant.
 *
 * The two submission tools are gated on the SEPARATE `admin.forms.submissions.read` permission —
 * exactly what the host's admin submission routes check, since submissions are visitor
 * data with their own permission tier, not form-configuration state.
 */
const FORM_PROVIDER_SCHEMA = {
  type: "object", additionalProperties: false, required: ["id", "config"],
  properties: {
    id: { type: "string", pattern: "^[a-z][a-z0-9_]{0,63}$", description: "Collection provider id from forms_list_providers. Existing definitions and history stay local when switching." },
    config: { type: "object", additionalProperties: { type: "string" }, description: "Public string-valued settings described by forms_list_providers; never credentials or secrets." },
  },
} as const;

export const formsAgentToolCatalog: AgentToolDefinition[] = [
  defineTool({
    name: "forms_list_providers",
    inputExample: {},
    purpose: "List the available services that can collect form answers.",
    description: [
      "List the available services that can collect form answers.",
      "Use when: You need to choose a form provider or check where it puts answers.",
      "Don't use when: You need a list of forms already created. Use forms_list_definitions.",
      "Arguments: Call before selecting a provider in forms_create_definition or forms_update_definition.",
      "Returns: Provider ids, public settings, answer locations, and validation behavior. Unavailable settings include an explanation.",
      "Side effects: Reads provider options without changing any form.",
      "Fails when: Provider details are unavailable or you lack permission to manage forms.",
    ].join("\n"),
    sideEffects: "none",
    authorization: { permission: FORMS_MANAGE_PERMISSION },
    inputSchema: NO_INPUT_SCHEMA,
  }),
  defineTool({
    name: "forms_list_definitions",
    inputExample: {},
    purpose: "List the forms already set up on this site.",
    description: [
      "List the forms already set up on this site.",
      "Use when: You need to browse forms or find a form by name or link.",
      "Don't use when: You need answers submitted to a form. Use forms_list_submissions.",
      "Arguments: No arguments are required.",
      "Returns: The form id, name, slug, status, and field count for each form. Use formId when editing a form or listing its answers.",
      "Side effects: Reads the list without changing forms.",
      "Fails when: You lack permission to manage forms or the list cannot be read.",
    ].join("\n"),
    sideEffects: "none",
    authorization: { permission: FORMS_MANAGE_PERMISSION },
    inputSchema: NO_INPUT_SCHEMA,
  }),
  defineTool({
    name: "forms_create_definition",
    inputExample: {"name": "Contact us", "slug": "contact", "fields": [{"id": "email", "label": "Email", "type": "email", "required": true}]},
    purpose: "Create a form with a name, link, and complete set of fields.",
    description: [
      "Create a form with a name, link, and complete set of fields.",
      "Use when: You need a new contact form, survey, or signup form.",
      "Don't use when: You want to edit a form that already exists. Use forms_update_definition.",
      "Arguments: Use a unique permanent slug. Use type select and supply values and labels for dropdown choices. Check providers with forms_list_providers before choosing one.",
      "Returns: The saved form definition and its id. To place it in rich text, use widgets_create_instance with a contact-form widget and formDefinitionId, then widgets_insert_embed. For HTML pages, use a data-embed-config marker with {type:\"form\",id:<id or slug>}.",
      "Side effects: Saves the form definition. It does not place the form on a page.",
      "Fails when: The slug is taken, field or provider settings are invalid, or access is denied.",
    ].join("\n"),
    sideEffects: "mutates-durable-state",
    authorization: { permission: FORMS_MANAGE_PERMISSION },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["name", "slug", "fields"],
      properties: {
        name: { type: "string", minLength: 1, maxLength: MAX_NAME_LENGTH, description: "Human-readable form name shown in the admin UI." },
        slug: {
          type: "string",
          pattern: SLUG_PATTERN.source,
          description: "Permanent URL slug. Lowercase letters, digits and hyphens; must start with a letter or digit; max 64 characters. Cannot be changed later, and must not already exist in this workspace.",
        },
        fields: FIELDS_SCHEMA,
        notify: NOTIFY_SCHEMA,
        provider: FORM_PROVIDER_SCHEMA,
      },
    },
  }),
  defineTool({
    name: "forms_update_definition",
    inputExample: {"formId": "example-form", "expectedVersion": 1, "name": "Contact our team"},
    purpose: "Edit the fields, name, notifications, or provider for an existing form.",
    description: [
      "Edit the fields, name, notifications, or provider for an existing form.",
      "Use when: A saved form needs changes to what it asks, where answers go, or who gets notified.",
      "Don't use when: You only need to turn the form off or on. Use forms_set_definition_status.",
      "Arguments: Use the form id and expectedVersion from {{read:form_definition}}. Keep every existing field id in a replacement list. Check forms_list_providers before switching providers and explain its answer location and validation.",
      "Returns: The saved definition and current version.",
      "Side effects: Saves the supplied changes and preserves the permanent slug. After a provider switch, republish affected static pages and their delivery settings.",
      "Fails when: The version is stale, an existing field id is omitted, a value is invalid, or access is denied.",
    ].join("\n"),
    sideEffects: "mutates-durable-state",
    authorization: { permission: FORMS_MANAGE_PERMISSION },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["formId", "expectedVersion"],
      properties: {
        formId: FORM_ID_SCHEMA,
        expectedVersion: { type: "integer", minimum: 0, description: "The record's version from {{read:form_definition}}. Required." },
        name: { type: "string", minLength: 1, maxLength: MAX_NAME_LENGTH, description: "New form name. Omit to leave unchanged." },
        fields: FIELDS_SCHEMA,
        notify: NOTIFY_SCHEMA,
        provider: FORM_PROVIDER_SCHEMA,
      },
    },
  }),
  defineTool({
    name: "forms_set_definition_status",
    inputExample: {"formId": "example-form", "status": "active"},
    purpose: "Turn a form on or take it out of service.",
    description: [
      "Turn a form on or take it out of service.",
      "Use when: You want to stop accepting new answers or reopen a form.",
      "Don't use when: You want to edit questions, notifications, or a provider. Use forms_update_definition.",
      "Arguments: Get the form id from forms_list_definitions. Choose active to reopen it or disabled to stop accepting answers.",
      "Returns: The saved form status.",
      "Side effects: Changes whether people can submit the form. Existing submissions remain saved.",
      "Fails when: The form id or requested status is invalid, the form is missing, or access is denied.",
    ].join("\n"),
    sideEffects: "mutates-durable-state",
    authorization: { permission: FORMS_MANAGE_PERMISSION },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["formId", "status"],
      properties: {
        formId: FORM_ID_SCHEMA,
        status: {
          type: "string",
          enum: ["active", "disabled"],
          description: "'disabled' takes the form out of service (its stored submissions are retained); 'active' puts it back.",
        },
      },
    },
  }),
  defineTool({
    name: "forms_list_submissions",
    inputExample: {"formId": "example-form"},
    purpose: "List the answers submitted to one form, newest first.",
    description: [
      "List the answers submitted to one form, newest first.",
      "Use when: You want to browse recent contact messages, signups, or survey answers.",
      "Don't use when: You already know the submission id and only want that answer. Use forms_get_submission.",
      "Arguments: Use the form id from forms_list_definitions. Pass nextCursor back as cursor for another page.",
      "Returns: Submission ids, field values, source IPs, submission times, and the next cursor when available.",
      "Side effects: Reads saved submissions without changing them.",
      "Fails when: The form does not exist, access is denied, or a page argument is invalid.",
    ].join("\n"),
    sideEffects: "none",
    authorization: { permission: "admin.forms.submissions.read" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["formId"],
      properties: {
        formId: FORM_ID_SCHEMA,
        limit: {
          type: "integer",
          minimum: SUBMISSIONS_MIN_LIMIT,
          maximum: SUBMISSIONS_MAX_LIMIT, clamp: true,
          description: `Page size, ${SUBMISSIONS_MIN_LIMIT}-${SUBMISSIONS_MAX_LIMIT}. Defaults to ${SUBMISSIONS_DEFAULT_LIMIT} if omitted.`,
        },
        cursor: { type: "string", description: "Opaque pagination cursor from a previous call's nextCursor. Omit for the first page." },
      },
    },
  }),
  defineTool({
    name: "forms_get_submission",
    inputExample: {"formId": "example-form", "submissionId": "example-submission"},
    purpose: "Read one saved answer to a form.",
    description: [
      "Read one saved answer to a form.",
      "Use when: You want the full fields for a specific submission.",
      "Don't use when: You need to browse answers or find their ids. Use forms_list_submissions.",
      "Arguments: Pass the form id and submission id from the list.",
      "Returns: The answer values, source IP, and submission time.",
      "Side effects: Reads the submission without updating it.",
      "Fails when: The submission is missing from that form or access is denied.",
    ].join("\n"),
    sideEffects: "none",
    authorization: { permission: "admin.forms.submissions.read" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["formId", "submissionId"],
      properties: { formId: FORM_ID_SCHEMA, submissionId: SUBMISSION_ID_SCHEMA },
    },
  }),
  defineTool({
    name: "forms_pull_submissions",
    inputExample: {},
    purpose: "Import form answers collected by a static site host.",
    description: [
      "Import form answers collected by a static site host.",
      "Use when: The user asks to bring new answers from a published static site into the local Submissions list.",
      "Don't use when: You only need to browse answers already saved here. Use forms_list_submissions.",
      "Arguments: Supply a hosting target id to pull only from that target. Leave it out to pull from every host that collects answers.",
      "Returns: Totals by host and form for imported, previously imported, unmatched, and failed submissions. A concurrent pull can return ran false with reason already-running.",
      "Side effects: Validates and saves new answers, sends normal notifications, and clears only successfully stored rows at the host. Repeating the pull does not duplicate saved answers.",
      "Fails when: Access is denied or a host cannot be reached. Unmatched or invalid submissions are included in the counts.",
    ].join("\n"),
    sideEffects: "mutates-durable-state",
    authorization: { permission: FORMS_MANAGE_PERMISSION },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        targetId: { type: "string", minLength: 1, maxLength: 64, description: "Optional hosting target id to pull from that target only. Omit to pull from every hosting target that receives forms." },
      },
    },
  }),
  defineTool({
    name: "forms_delivery_status",
    inputExample: {},
    purpose: "Check whether form answers reached their configured destinations.",
    description: [
      "Check whether form answers reached their configured destinations.",
      "Use when: You want to investigate an answer that was not delivered or is waiting for another attempt.",
      "Don't use when: You want to see what the visitor answered. Use forms_get_submission.",
      "Arguments: Pass an optional submission id. Without it, the tool lists the most recent unfinished deliveries.",
      "Returns: Each delivery status, attempt count, next retry time, and short error code. Answers, credentials, and destination addresses are excluded.",
      "Side effects: Reads delivery records without retrying or resending them.",
      "Fails when: The submission selector or limit is invalid, or access to delivery records is denied.",
    ].join("\n"),
    sideEffects: "none",
    authorization: { permission: "admin.forms.submissions.read" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        submissionId: SUBMISSION_ID_SCHEMA,
        limit: {
          type: "integer",
          minimum: 1,
          maximum: DELIVERY_STATUS_MAX_LIMIT, clamp: true,
          description: `Without submissionId: how many unfinished deliveries to list, 1-${DELIVERY_STATUS_MAX_LIMIT}. Defaults to ${DELIVERY_STATUS_MAX_LIMIT}.`,
        },
      },
    },
  }),
];
