/**
 * @file The trusted producer: the only path that resolves content and writes notifications.
 *
 * Split from the member client on purpose. A producer receives a host-supplied scope, a template
 * source, a digest and a store; a client receives one fixed scope and can only read its inbox,
 * mark items read and move its own preference revision. No client method accepts a scope or a
 * template.
 *
 * The dependency object is the injection seam: a future external-channel provider or policy
 * binds here (and to the scoped store port) without changing the client or item contracts.
 */
import type { Clock, IdGenerator } from '@jini-ai/core/primitives';
import { toIsoDateTime } from '@jini-ai/core/primitives';
import type { InboxItem, NotificationScope, NotifyReceipt } from './contracts.js';
import { NotificationEventConflictError, NotificationInputError, NotificationTemplateError } from './errors.js';
import { normalizeNotificationScope } from './scope.js';
import type { NotificationsStore, StoredNotificationEvent } from './store.js';
import { type NotificationEventDigest, type NotificationTemplateSource } from './template.js';

/** A trusted producer call. The host supplies the target scope and rendered template inputs. */
export interface NotifyRequest {
  readonly scope: NotificationScope;
  readonly eventId: string;
  readonly templateId: string;
  readonly variables?: Readonly<Record<string, string>>;
  readonly category: string;
}

/** The producer surface a host server binds. There is deliberately no client scope argument. */
export interface NotificationProducer {
  notify(required: NotifyRequest): Promise<NotifyReceipt>;
}

/** What a producer needs from its host. */
export interface NotificationProducerDependencies {
  readonly store: NotificationsStore;
  readonly templates: NotificationTemplateSource;
  readonly digest: NotificationEventDigest;
  readonly clock: Clock;
  readonly newId: IdGenerator;
}

function requiredText({ value, field }: { value: unknown; field: string }): string {
  if (typeof value !== 'string') throw new NotificationInputError({ message: `${field} must be a non-empty string` });
  const trimmed = value.trim();
  if (trimmed.length === 0) throw new NotificationInputError({ message: `${field} must be a non-empty string` });
  return trimmed;
}

function normalizeVariables({ variables }: { variables: Readonly<Record<string, string>> | undefined }): Readonly<Record<string, string>> {
  const entries = Object.entries(variables ?? {});
  for (const [name, value] of entries) {
    if (typeof value !== 'string') throw new NotificationInputError({ message: `template variable ${name} must be a string` });
  }
  return Object.freeze(Object.fromEntries(entries));
}

/** Canonical event identity: sorted variable keys, so object order cannot fake a conflict. */
function canonicalEventIdentity(required: {
  templateId: string; category: string; variables: Readonly<Record<string, string>>;
}): string {
  const variables = Object.keys(required.variables).sort()
    .map(name => `${JSON.stringify(name)}:${JSON.stringify(required.variables[name])}`).join(',');
  return `template:${JSON.stringify(required.templateId)};category:${JSON.stringify(required.category)};variables:{${variables}}`;
}

/**
 * A digest that returns its own input would persist the reversible identity (and every raw
 * variable) in the event row. Refuse it instead of trusting the injected implementation.
 *
 * The digest is opaque: only an explicit blank check runs here, and the exact nonblank value is
 * returned unchanged so replay comparison and store persistence see the same bytes. Trimming it
 * would let a padded digest satisfy replay here and then conflict in a store that trims.
 */
function eventDigest(required: {
  digest: NotificationEventDigest; identity: string;
}): string {
  const value = required.digest.digest({ text: required.identity });
  if (typeof value !== 'string' || value.trim().length === 0) throw new NotificationInputError({ message: 'digest must return a non-empty string' });
  if (value === required.identity) throw new NotificationInputError({ message: 'digest must not return its input; supply an established irreversible digest' });
  return value;
}

function replay({ existing, digest }: { existing: StoredNotificationEvent; digest: string }): NotifyReceipt {
  if (existing.digest !== digest) throw new NotificationEventConflictError({ eventId: existing.eventId });
  return Object.freeze({ itemId: existing.itemId, eventId: existing.eventId, replayed: true });
}

/** Rendered content from the host template source; an empty render is a template failure. */
function renderContent(required: {
  templates: NotificationTemplateSource;
  templateId: string;
  variables: Readonly<Record<string, string>>;
  category: string;
}): { title: string; body: string } {
  const content = required.templates.render({
    templateId: required.templateId, variables: required.variables, category: required.category,
  });
  if (typeof content.title !== 'string' || content.title.length === 0 || typeof content.body !== 'string' || content.body.length === 0) {
    throw new NotificationTemplateError({ templateId: required.templateId, message: `Template ${required.templateId} rendered empty content.` });
  }
  return { title: content.title, body: content.body };
}

/**
 * Creates the trusted producer over an injected store, template source, digest, clock and id
 * generator.
 *
 * An exact replay returns the first receipt even after intervening reads or preference changes.
 * A conflicting reuse of the event id is refused without writing. Content is resolved only after
 * the replay check, so a changed template source cannot rewrite an existing event.
 *
 * @example
 * const producer = createNotificationProducer({ store, templates, digest, clock, newId });
 * await producer.notify({ scope, eventId: 'evt-1', templateId: 'welcome', variables: { name: 'Ada' }, category: 'account' });
 * @complexity O(1) store reads plus the template render for a new event.
 */
export function createNotificationProducer(required: NotificationProducerDependencies): NotificationProducer {
  return {
    async notify(request: NotifyRequest): Promise<NotifyReceipt> {
      const scope = normalizeNotificationScope({ scope: request.scope });
      const eventId = requiredText({ value: request.eventId, field: 'eventId' });
      const templateId = requiredText({ value: request.templateId, field: 'templateId' });
      const category = requiredText({ value: request.category, field: 'category' });
      const variables = normalizeVariables({ variables: request.variables });
      const identity = canonicalEventIdentity({ templateId, category, variables });
      const digest = eventDigest({ digest: required.digest, identity });

      const existing = await required.store.readEvent({ scope, eventId });
      if (existing) return replay({ existing, digest });

      const content = renderContent({ templates: required.templates, templateId, variables, category });
      // One clock sample keeps the item timestamp consistent.
      const createdAt = toIsoDateTime({ epochMs: required.clock.nowMs() });
      // Canonicalize the generated id once: the row, the sequence key, the event and the receipt all
      // carry this exact value, so a padded generator cannot create an id the client (which trims on
      // read) can never address.
      const itemId = requiredText({ value: required.newId.newId(), field: 'itemId' });
      const item: InboxItem = {
        itemId, eventId, category, title: content.title, body: content.body, createdAt, readAt: null,
      };
      const appended = await required.store.appendEvent({ scope, eventId, digest, item });
      if (appended.status === 'replayed' && appended.event.digest !== digest) {
        throw new NotificationEventConflictError({ eventId });
      }
      return Object.freeze({ itemId: appended.event.itemId, eventId, replayed: appended.status === 'replayed' });
    },
  };
}
