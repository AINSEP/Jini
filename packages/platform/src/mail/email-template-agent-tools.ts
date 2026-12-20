/**
 * @file Email-template tools. Same permissions as the Pages HTML tools they mirror: reading is
 * `content.read`, writing raw HTML is `pages.edit_html` (a template is raw HTML on Pages storage).
 */

import type { AgentToolDefinition } from "@jini-ai/core";

const FIELD_CONTRACT =
  "A template is a full HTML email document. Its <title> is the subject (it may use fields). Fill-in fields are " +
  "written {{name}} anywhere in the HTML or the subject and declared in the head as " +
  '<meta name="email-fields" content="name=Ada, orderId">, each name optionally =sample (the value previews use). ' +
  "Values are HTML-escaped; a field with no value renders empty and is listed in missingFields. " +
  "Use table layout and inline styles: mail clients ignore most CSS and all script. Scripts run only in the admin " +
  "preview; sent emails are static HTML with <script>, on* handlers, javascript: URLs, <iframe>/<object>/<embed> " +
  "and comments removed.";

const VALUES_SCHEMA = {
  type: "object",
  description: "Field values by name, e.g. {\"name\":\"Ada\"}.",
  additionalProperties: { type: ["string", "number", "boolean"] },
};

/** The host's names the email-template catalog text and authorization carry. */
export interface EmailTemplatesHostCopy {
  /** The host permission that writes raw HTML (its Pages HTML edit permission), named in the write tools' text and authorization. */
  readonly editHtmlPermission: string;
}

/** The read-only list tool: no host wording, so it is a static declaration. */
const EMAIL_TEMPLATE_LIST_TOOL = {
  name: "email_template_list",
  purpose: "List this site's saved HTML email templates with subjects, fields, and versions.",
  description: `List this site's saved HTML email templates, ordered most recently updated first.
Use when: Browsing available email templates, finding a template id before reading or editing it, or checking template subjects and declared fields.
Don't use when: Reading a template's full HTML body — use email_template_get instead; rendering a template with sample or real values — use email_template_preview instead; creating or updating a template — use email_template_create or email_template_edit instead.
Arguments: limit (optional integer 1–100, default 25) caps page size; cursor (optional string) is the nextCursor token returned by an earlier email_template_list call.
Returns: { templates: [{ id, name, subject, fields, version, updatedAt }], nextCursor? }. Pass id to email_template_get or email_template_preview, and pass nextCursor back as cursor for the next page.
Side effects: None; read-only listing of saved templates.
Fails when: Caller lacks content.read permission (EMAIL_TEMPLATES_FORBIDDEN), input is not an object (ToolInputError), or limit or cursor is invalid (EMAIL_TEMPLATES_INVALID_INPUT).
Keywords: email templates, list newsletters, transactional mail, "Show me all my email templates", "What email templates do we have saved?"`,
  sideEffects: "none" as const,
  authorization: { permission: "content.read" },
  inputSchema: { type: "object", additionalProperties: false, properties: { limit: { type: "integer", minimum: 1, maximum: 100, clamp: true }, cursor: { type: "string" } } },
};

/** The read-only get tool: carries the field contract, which is static text. */
const EMAIL_TEMPLATE_GET_TOOL = {
  name: "email_template_get",
  purpose: "Read one saved HTML email template, including its HTML, version, and fields.",
  inputExample: { id: "welcome-email" },
  description: `Read one saved HTML email template by id, including its full HTML document, subject, declared fields, undeclaredFields, and current version.
Use when: Inspecting a template's HTML markup or fetching its current version before calling email_template_edit.
Don't use when: Finding which templates exist — use email_template_list instead; seeing how a template renders with substituted field values — use email_template_preview instead; editing the HTML — use email_template_edit instead.
Arguments: id (required non-empty string, max 200 characters) is the template id returned by email_template_list or email_template_create. A template is a full HTML email document whose <title> is the subject; {{name}} placeholders are declared via <meta name="email-fields" content="name=Ada, orderId"> and HTML-escaped on render, with table layout and inline styles for email clients.
Returns: { id, name, subject, fields, version, updatedAt, html, undeclaredFields }. Pass version back as expectedVersion when calling email_template_edit.
Side effects: None; read-only fetch of one saved template.
Fails when: Caller lacks content.read permission (EMAIL_TEMPLATES_FORBIDDEN), input is not an object (ToolInputError), id is missing or exceeds 200 characters (EMAIL_TEMPLATES_INVALID_INPUT), or no live template exists for id (EMAIL_TEMPLATES_NOT_FOUND).
Keywords: read email template, open email html, inspect message layout, "Open the welcome email template HTML", "Show me the code for the order confirmation email"`,
  sideEffects: "none" as const,
  authorization: { permission: "content.read" },
  inputSchema: { type: "object", additionalProperties: false, required: ["id"], properties: { id: { type: "string" } } },
};

/** The read-only preview tool: renders and sends nothing. */
const EMAIL_TEMPLATE_PREVIEW_TOOL = {
  name: "email_template_preview",
  purpose: "Render a saved or draft HTML email template with field values without sending.",
  description: `Render a saved email template or unsaved HTML markup with field values to inspect the resulting email without sending it.
Use when: Checking how an email template looks with specific values, verifying missingFields or undeclaredFields, or inspecting the exact static HTML and plain-text output that would be sent.
Don't use when: Reading raw unrendered template HTML or its version — use email_template_get instead; saving changes to a template — use email_template_edit or email_template_create instead.
Arguments: Pass id (max 200 characters) for a saved template or html for unsaved markup (html takes precedence if both are passed); values (optional object mapping field names to string, number, or boolean values); mode is "admin" (default, fills declared samples for missing values and keeps scripts for sandboxed preview) or "sent" (static email HTML with scripts stripped, samples unused, plus plain-text alternative).
Returns: { subject, html, missingFields, undeclaredFields, mode, scriptsStripped, text? }. text is included only when mode is "sent".
Side effects: None; renders in memory and sends no email.
Fails when: Caller lacks content.read permission (EMAIL_TEMPLATES_FORBIDDEN), input is not an object (ToolInputError), neither valid id nor html is provided or values/mode is invalid (EMAIL_TEMPLATES_INVALID_INPUT), or the requested saved id does not exist (EMAIL_TEMPLATES_NOT_FOUND).
Keywords: preview email, test email template, render newsletter, "Preview the welcome email with Ada as the name", "Check what the confirmation email will look like when sent"`,
  sideEffects: "none" as const,
  authorization: { permission: "content.read" },
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: { id: { type: "string" }, html: { type: "string" }, values: VALUES_SCHEMA, mode: { type: "string", enum: ["admin", "sent"] } },
  },
};

/** The create and edit tools: the only ones whose text and authorization name the host's edit-HTML permission. */
function emailTemplateWriteTools({ copy }: { copy: EmailTemplatesHostCopy }): AgentToolDefinition[] {
  return [
  {
      name: "email_template_create",
      purpose: "Create a new HTML email template from full HTML or a starter skeleton.",
      inputExample: { name: "New member welcome", subject: "Welcome to the studio" },
      description: `Create a new HTML email template in this site's template store.
Use when: Adding a brand-new email template either by supplying full HTML or by generating a starter document from subject and fields.
Don't use when: Updating an existing template's HTML — use email_template_edit instead; testing unsaved HTML without saving it — use email_template_preview instead.
Arguments: name (required non-empty string, max 200 characters) is the admin-facing template name; html (optional string) provides the complete HTML document; subject (optional string, defaults to name) and fields (optional array of field names, each optionally name=sample) build a starter email only when html is omitted. ${FIELD_CONTRACT}
Returns: { id, name, subject, fields, version, updatedAt, html, undeclaredFields }, matching email_template_get. Pass id and version to email_template_edit for follow-up edits.
Side effects: Creates a new saved email template record and initial revision in durable storage. Does not send any email.
Fails when: Caller lacks ${copy.editHtmlPermission} permission (EMAIL_TEMPLATES_FORBIDDEN), input is not an object (ToolInputError), name is blank/over 200 chars or html/subject/fields is malformed (EMAIL_TEMPLATES_INVALID_INPUT), or the call is aborted.
Keywords: create email template, new email layout, add newsletter template, "Create a new welcome email template", "Make an order confirmation email template"`,
      sideEffects: "mutates-durable-state" as const,
      authorization: { permission: copy.editHtmlPermission },
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["name"],
        properties: {
          name: { type: "string", maxLength: 200, description: "Admin-facing name, e.g. Order confirmation." },
          html: { type: "string", description: "The full HTML document." },
          subject: { type: "string", description: "Starter only (ignored with html): the subject; defaults to name." },
          fields: { type: "array", items: { type: "string" }, description: "Starter only (ignored with html): field names, each optionally name=sample." },
        },
      },
    },
  {
      name: "email_template_edit",
      purpose: "Replace a saved email template's HTML document with version conflict checking.",
      inputExample: { id: "welcome-email", html: "<!doctype html><html><body><p>Welcome to the studio.</p></body></html>", expectedVersion: 3 },
      description: `Replace an existing email template's entire HTML document using optimistic concurrency checking.
Use when: Updating the HTML, subject, or declared fields of an existing saved email template after reading its current version with email_template_get.
Don't use when: Creating a new template — use email_template_create instead; previewing draft HTML without saving — use email_template_preview instead.
Arguments: id (required non-empty string, max 200 characters) from email_template_list or email_template_get; html (required non-empty string) is the full replacement HTML document; expectedVersion (required positive integer) must equal the version returned by email_template_get. ${FIELD_CONTRACT}
Returns: { id, name, subject, fields, version, updatedAt, html, undeclaredFields } for the saved template, with an incremented version.
Side effects: Overwrites the template's stored HTML document and records a new revision when expectedVersion matches. Writes nothing on conflict and sends no email.
Fails when: Caller lacks ${copy.editHtmlPermission} permission (EMAIL_TEMPLATES_FORBIDDEN), input is not an object or expectedVersion is missing or malformed (ToolInputError), id or html is invalid or expectedVersion is below 1 (EMAIL_TEMPLATES_INVALID_INPUT), id does not exist (EMAIL_TEMPLATES_NOT_FOUND), or expectedVersion is stale or another writer edited the template concurrently (EMAIL_TEMPLATES_VERSION_CONFLICT).
Keywords: edit email template, update email html, change email text, "Update the welcome email template copy", "Edit the HTML of the receipt email"`,
      sideEffects: "mutates-durable-state" as const,
      authorization: { permission: copy.editHtmlPermission },
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["id", "html", "expectedVersion"],
        properties: { id: { type: "string" }, html: { type: "string" }, expectedVersion: { type: "integer", minimum: 1 } },
      },
    },
  ];
}

/**
 * The email-template tool catalog, bound once by the host with its {@link EmailTemplatesHostCopy};
 * bound with the host's own permission name, the model-facing text is the host's original catalog text.
 */
export function createEmailTemplatesAgentToolCatalog({ copy }: { copy: EmailTemplatesHostCopy }, _optional: Record<string, never> = {}): AgentToolDefinition[] {
  return [EMAIL_TEMPLATE_LIST_TOOL, EMAIL_TEMPLATE_GET_TOOL, ...emailTemplateWriteTools({ copy }), EMAIL_TEMPLATE_PREVIEW_TOOL];
}
