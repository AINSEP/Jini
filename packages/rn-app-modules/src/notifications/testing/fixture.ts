/**
 * @file The synthetic notifications fixture: one private in-memory store, one trusted producer
 * and member-scoped clients over deterministic ids, time and digest.
 *
 * Mode is always `preview`, and the partition is always `preview`: `test` and `live` scopes are
 * refused at this boundary. There is no provider transport, network or credential. The fixture
 * proves the contract; it is never evidence that a push or email provider works.
 */
import type { NotificationScope } from '../core/contracts.js';
import { NotificationInputError } from '../core/errors.js';
import { createNotificationProducer, type NotificationProducer } from '../core/producer.js';
import { createNotificationsClient, type NotificationsClient } from '../core/client.js';
import { normalizeNotificationScope } from '../core/scope.js';
import { createInMemoryNotificationsStore } from './memory-store.js';
import {
  createSyntheticClock, createSyntheticEventDigest, createSyntheticIdGenerator, createSyntheticTemplateSource,
  type SyntheticClock,
} from './synthetic.js';

/** The fixture partition: a preview app and member that do not exist. */
export const SYNTHETIC_NOTIFICATION_SCOPE: NotificationScope = Object.freeze({
  appId: 'synthetic-app',
  environment: 'preview',
  memberId: 'synthetic-member',
});

/** A client partition choice inside the fixture. Only the preview environment is accepted. */
export interface SyntheticScopeChoice {
  readonly appId?: string;
  readonly memberId?: string;
  /** Typed as preview so the test/live refusal is visible before runtime. */
  readonly environment?: 'preview';
}

/** What a preview or test binds. `clientFor` exists to prove isolation, not to widen a client. */
export interface SyntheticNotificationsFixture {
  readonly mode: 'preview';
  readonly scope: NotificationScope;
  readonly producer: NotificationProducer;
  readonly client: NotificationsClient;
  readonly clock: SyntheticClock;
  /** A client for another app or member over the SAME private store, so isolation is observable. */
  clientFor(choice: SyntheticScopeChoice): NotificationsClient;
}

/** Options for {@link createSyntheticNotificationsFixture}; every field has a deterministic default. */
export interface SyntheticNotificationsFixtureOptions {
  readonly appId?: string;
  readonly memberId?: string;
  readonly nowMs?: number;
}

/**
 * The preview fake must never be pointed at a host's real test or live partition.
 *
 * At fixture creation this guards the options and `clientFor`; the producer wrapper below calls it
 * again on every notify request, so the refusal also covers the scope a JavaScript caller passes
 * at call time.
 */
function assertPreviewOnly({ environment }: { environment: unknown }): void {
  if (environment !== undefined && environment !== 'preview') {
    throw new NotificationInputError({ message: 'the synthetic fixture is preview-only; bind a host store for test or live data' });
  }
}

/**
 * Wraps the trusted producer so a non-preview request is refused before any digest, render or
 * store effect. `notify` is asynchronous, so the refusal rejects the returned promise exactly like
 * a generic producer failure; a synchronous throw here would escape a JavaScript caller's catch.
 *
 * The caller's scope is read exactly once through {@link normalizeNotificationScope}, which returns
 * a frozen copy. That snapshot is both checked and forwarded, so a mutable scope accessor that
 * changed its environment between reads could never smuggle a live scope past the check.
 */
function previewOnlyProducer({ producer }: { producer: NotificationProducer }): NotificationProducer {
  return {
    async notify(request) {
      const scope = normalizeNotificationScope({ scope: request.scope });
      assertPreviewOnly({ environment: scope.environment });
      return producer.notify({ ...request, scope });
    },
  };
}

/**
 * Creates the preview fixture.
 *
 * @example
 * const fixture = createSyntheticNotificationsFixture();
 * await fixture.producer.notify({ scope: fixture.scope, eventId: 'evt-1', templateId: 'welcome', variables: { name: 'Ada' }, category: 'account' });
 * const page = await fixture.client.listInbox();
 * @complexity O(1) construction.
 */
export function createSyntheticNotificationsFixture(required: SyntheticNotificationsFixtureOptions = {}): SyntheticNotificationsFixture {
  // A JavaScript caller can pass an environment the type does not declare; refuse it anyway.
  assertPreviewOnly({ environment: (required as Record<string, unknown>).environment });
  const scope = normalizeNotificationScope({
    scope: {
      appId: required.appId ?? SYNTHETIC_NOTIFICATION_SCOPE.appId,
      environment: 'preview',
      memberId: required.memberId ?? SYNTHETIC_NOTIFICATION_SCOPE.memberId,
    },
  });
  const store = createInMemoryNotificationsStore();
  const clock = createSyntheticClock(required.nowMs === undefined ? {} : { nowMs: required.nowMs });
  const producer = previewOnlyProducer({
    producer: createNotificationProducer({
      store,
      templates: createSyntheticTemplateSource(),
      digest: createSyntheticEventDigest(),
      clock,
      newId: createSyntheticIdGenerator(),
    }),
  });
  return {
    mode: 'preview',
    scope,
    producer,
    clock,
    client: createNotificationsClient({ store, scope, clock }),
    clientFor: (choice: SyntheticScopeChoice) => {
      assertPreviewOnly({ environment: (choice as Record<string, unknown>).environment });
      return createNotificationsClient({
        store,
        scope: {
          appId: choice.appId ?? scope.appId,
          environment: 'preview',
          memberId: choice.memberId ?? scope.memberId,
        },
        clock,
      });
    },
  };
}
