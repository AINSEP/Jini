import { EmailSenderError, validateEmailSourceTemplate, type EmailSender, type EmailSourceDescription, type EmailSourceField,
  type EmailBinding, type EmailSourceRequest, type EmailTemplatePort, type ResolvedEmailEvent } from "@jini-ai/core/contracts/mail";
import type { EmailAddress } from '@jini-ai/core/contracts/mail';

/** A preparation result is suitable for freezing in the sender's existing job, never a new queue. */
export interface PreparedSenderEmail {
  readonly bindingId: string;
  readonly templateId: string;
  readonly templateVersion: string;
  readonly to: EmailAddress;
  readonly replyTo: EmailAddress;
  readonly subject: string;
  readonly html: string;
  readonly text: string;
  readonly purpose: EmailSourceDescription["purpose"];
  readonly lane: EmailSourceDescription["lane"];
  readonly warnings: readonly string[];
}

/** Selects declared values, refusing missing required answers and warning on absent optional ones. */
function templateValues(required: {
  fields: readonly EmailSourceField[]; tokens: readonly string[]; values: Readonly<Record<string, string>>;
}, _optional: Record<string, never> = {}): { values: Record<string, string>; warnings: string[] } {
  const fields = new Map(required.fields.map(field => [field.token, field]));
  const warnings: string[] = [];
  const values = Object.fromEntries(required.tokens.map(token => {
    const value = Object.hasOwn(required.values, token) ? required.values[token] : undefined;
    if (typeof value === "string" && value !== "") return [token, value];
    if (fields.get(token)?.required) throw new EmailSenderError({ code: "missing_value" });
    warnings.push(token);
    return [token, ""];
  }));
  return { values, warnings };
}

/** Resolves only a source-permitted recipient; configuration and missing answers fail separately.
 * @complexity O(permitted choices + resolved recipients); no I/O. */
function recipientAddress(
  { source, resolved, recipientId }: { source: EmailSourceDescription; resolved: ResolvedEmailEvent; recipientId: string },
  _optional: Record<string, never> = {},
): EmailAddress {
  if (!source.permittedRecipients.some(choice => choice.id === recipientId)) throw new EmailSenderError({ code: "configuration" });
  const recipient = resolved.recipients.find(choice => choice.id === recipientId);
  if (!recipient) throw new EmailSenderError({ code: "missing_value" });
  return recipient.address;
}

type PrepareSenderEmailRequest = EmailSourceRequest & {
  readonly sender: EmailSender;
  readonly templates: EmailTemplatePort;
  readonly eventId: string;
};

async function describeEmail({ sender, workspaceId, principalId, sourceId }: PrepareSenderEmailRequest): Promise<EmailSourceDescription> {
  const source = await sender.describeSource({ workspaceId, principalId, sourceId });
  if (source.senderId !== sender.id || source.sourceId !== sourceId) throw new EmailSenderError({ code: "ownership" });
  return source;
}

/** Resolves authoritative event data and the saved binding, then calls the existing renderer.
 * No preview samples, envelope overrides or delivery effects enter this operation.
 * @throws EmailSenderError for ownership, inactive/pre-activation events, readiness, compatibility or missing data; port errors propagate.
 * @complexity O(fields + declarations + placeholders); one describe, resolve and render per event. */
export async function prepareSenderEmail(required: PrepareSenderEmailRequest, _optional: Record<string, never> = {}): Promise<PreparedSenderEmail> {
  const source = await describeEmail(required);
  const binding = source.binding;
  if (!binding?.enabled) throw new EmailSenderError({ code: "configuration" });
  return renderBoundEmail(required, { source, binding });
}

/** Prepare one queued notification. Unbound, disabled and pre-activation events leave an empty plan. */
export async function prepareTriggeredSenderEmail(
  required: PrepareSenderEmailRequest & { readonly submittedAt: string },
  _optional: Record<string, never> = {},
): Promise<PreparedSenderEmail | null> {
  const source = await describeEmail(required);
  const binding = source.binding;
  // Use the stored submission timestamp to skip old events before reading answers or templates.
  if (!binding?.enabled || !occurredSinceActivation({ activatedAt: binding.activatedAt, occurredAt: required.submittedAt })) return null;
  return renderBoundEmail(required, { source, binding });
}

async function renderBoundEmail(
  { sender, templates, workspaceId, principalId, sourceId, eventId }: PrepareSenderEmailRequest,
  { source, binding }: { source: EmailSourceDescription; binding: EmailBinding },
): Promise<PreparedSenderEmail> {
  const context = { workspaceId, principalId, sourceId };
  if (!source.readiness.ready) throw new EmailSenderError({ code: "not_ready" });
  const templateContext = { workspaceId, principalId, templateId: binding.templateId };
  const template = await templates.describe(templateContext);
  validateEmailSourceTemplate({ fields: source.fields, template });
  const resolved = await sender.resolveEvent({ ...context, eventId });
  // MOVE: Compare against the latest activation so re-enabling cannot revive a backlog.
  if (!occurredSinceActivation({ occurredAt: resolved.occurredAt, activatedAt: binding.activatedAt })) throw new EmailSenderError({ code: "configuration" });
  const to = recipientAddress({ source, resolved, recipientId: binding.recipientId });
  const { values, warnings } = templateValues({ fields: source.fields, tokens: template.fields, values: resolved.values });
  const rendered = await templates.render({ ...templateContext, version: template.version, values });
  if (rendered.missingFields.length > 0) throw new EmailSenderError({ code: "missing_value" });
  return { bindingId: binding.bindingId, templateId: binding.templateId, templateVersion: template.version, to,
    replyTo: { email: binding.replyTo }, subject: rendered.subject, html: rendered.html, text: rendered.text,
    purpose: source.purpose, lane: source.lane, warnings };
}

/** True only for an event at or after the binding's activation; an unparsable time is never current. */
function occurredSinceActivation({ occurredAt, activatedAt }: { occurredAt: string; activatedAt: string | null | undefined }): boolean {
  if (!activatedAt) return false;
  return Date.parse(occurredAt) >= Date.parse(activatedAt);
}
