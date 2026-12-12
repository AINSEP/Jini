/**
 * @file Typed refusals shared by the producer, the client and persistence adapters.
 *
 * A scoped miss is deliberately indistinguishable from a missing id: another app's, another
 * member's or another environment's item must not produce a different error than a random one.
 *
 * One refusal is Jini-owned rather than a {@link NotificationsError}: a stale preference
 * revision throws `RecordVersionConflictError` from `@jini-ai/core/optimistic-concurrency`
 * (re-exported by `/notifications/core`, code `VERSION_CONFLICT`). A host that wants one clause
 * catches `error instanceof NotificationsError || error instanceof RecordVersionConflictError`,
 * or branches on `code`; the conflict carries `expectedVersion` and `currentVersion`.
 */

/** Machine code for a scoped lookup that found nothing the caller may see. */
export const NOTIFICATIONS_NOT_FOUND = 'NOTIFICATIONS_NOT_FOUND';

/** Machine code for reusing an event id with a different payload. */
export const NOTIFICATION_EVENT_CONFLICT = 'NOTIFICATION_EVENT_CONFLICT';

/** Machine code for malformed notification input. */
export const NOTIFICATION_INPUT_INVALID = 'NOTIFICATION_INPUT_INVALID';

/** Machine code for a template that cannot render trusted content. */
export const NOTIFICATION_TEMPLATE_FAILED = 'NOTIFICATION_TEMPLATE_FAILED';

/** Machine code for an id generator returning an id already used in the partition. */
export const NOTIFICATION_ID_COLLISION = 'NOTIFICATION_ID_COLLISION';

/** Base class so a host can catch every notifications refusal (except the Jini CAS conflict) once. */
export class NotificationsError extends Error {
  readonly code: string;

  constructor(required: { code: string; message: string }, optional: ErrorOptions = {}) {
    super(required.message, optional);
    this.name = new.target.name;
    this.code = required.code;
  }
}

/** No item with this id is visible in the caller's scope. */
export class NotificationNotFoundError extends NotificationsError {
  readonly itemId: string;

  /**
   * @param required.itemId - The id the caller asked for; echoing it reveals nothing.
   * @example throw new NotificationNotFoundError({ itemId: 'item-1' });
   */
  constructor(required: { itemId: string }, optional: ErrorOptions = {}) {
    super({ code: NOTIFICATIONS_NOT_FOUND, message: `No notification ${required.itemId} is visible to this member.` }, optional);
    this.itemId = required.itemId;
  }
}

/** An event id was reused with different content; nothing was written. */
export class NotificationEventConflictError extends NotificationsError {
  readonly eventId: string;

  constructor(required: { eventId: string }, optional: ErrorOptions = {}) {
    super({
      code: NOTIFICATION_EVENT_CONFLICT,
      message: `Event ${required.eventId} was already recorded with different content; it was not written again.`,
    }, optional);
    this.eventId = required.eventId;
  }
}

/** A value failed the module's own input validation before any write. */
export class NotificationInputError extends NotificationsError {
  constructor(required: { message: string }, optional: ErrorOptions = {}) {
    super({ code: NOTIFICATION_INPUT_INVALID, message: required.message }, optional);
  }
}

/** The host template source could not render trusted content for a template id. */
export class NotificationTemplateError extends NotificationsError {
  readonly templateId: string;

  constructor(required: { templateId: string; message: string }, optional: ErrorOptions = {}) {
    super({ code: NOTIFICATION_TEMPLATE_FAILED, message: required.message }, optional);
    this.templateId = required.templateId;
  }
}

/** An injected id generator returned an id already present in the partition; nothing was replaced. */
export class NotificationIdCollisionError extends NotificationsError {
  readonly itemId: string;

  constructor(required: { itemId: string }, optional: ErrorOptions = {}) {
    super({
      code: NOTIFICATION_ID_COLLISION,
      message: `Item id ${required.itemId} already exists in this notification scope; nothing was replaced.`,
    }, optional);
    this.itemId = required.itemId;
  }
}
