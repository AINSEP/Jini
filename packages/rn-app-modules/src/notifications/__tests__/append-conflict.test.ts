import { describe, expect, it } from 'vitest';
import {
  createInMemoryNotificationsStore, createSyntheticClock, createSyntheticIdGenerator, createSyntheticTemplateSource,
} from '../testing/index.js';
import { createNotificationProducer, NotificationEventConflictError } from '../core/index.js';
import type {
  NotificationEventDigest, NotificationScope, NotificationsStore, NotifyRequest, StoredNotificationEvent,
} from '../core/index.js';

async function failure(operation: Promise<unknown>): Promise<Error> {
  try {
    await operation;
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected the operation to fail');
}

interface RecordingDigest extends NotificationEventDigest {
  readonly tokens: readonly string[];
}

/** Opaque tokens like a host digest, in the order the producer asked for them. */
function recordingDigest(): RecordingDigest {
  const byIdentity = new Map<string, string>();
  const tokens: string[] = [];
  return {
    tokens,
    digest({ text }) {
      let token = byIdentity.get(text);
      if (token === undefined) {
        token = `digest-${byIdentity.size + 1}`;
        byIdentity.set(text, token);
      }
      tokens.push(token);
      return token;
    },
  };
}

describe('notification append conflict', () => {
  it('refuses a replay that carries another digest when an external append port violates its contract', async () => {
    const store = createInMemoryNotificationsStore();
    const clock = createSyntheticClock();
    const digest = recordingDigest();
    const templates = createSyntheticTemplateSource();
    const scope: NotificationScope = { appId: 'app-1', environment: 'preview', memberId: 'member-1' };

    const winningRequest: NotifyRequest = {
      scope, eventId: 'event-1', templateId: 'comment', variables: { author: 'Grace', subject: 'design notes' }, category: 'account',
    };
    // A second real producer over the unwrapped store: it is the one that actually wins the event.
    const winningProducer = createNotificationProducer({
      store, templates, digest, clock, newId: createSyntheticIdGenerator({ prefix: 'winner' }),
    });

    let handedBack: StoredNotificationEvent | null = null;
    // The store contract says appendEvent must throw NotificationEventConflictError when the event
    // id already exists with another digest. This external port violates that on purpose and hands
    // back the stored winner as a replay instead, so the producer's own defensive check must refuse.
    const contractViolatingStore: NotificationsStore = {
      ...store,
      async appendEvent({ scope: appendScope, eventId }) {
        await winningProducer.notify(winningRequest);
        const winner = await store.readEvent({ scope: appendScope, eventId });
        if (winner === null) throw new Error('expected the winning producer to record the event');
        handedBack = winner;
        return { status: 'replayed', event: winner };
      },
    };

    const losingRequest: NotifyRequest = {
      scope, eventId: 'event-1', templateId: 'welcome', variables: { name: 'Ada' }, category: 'account',
    };
    const losingProducer = createNotificationProducer({
      store: contractViolatingStore, templates, digest, clock, newId: createSyntheticIdGenerator({ prefix: 'loser' }),
    });

    // The read misses before the winner appends, so the losing producer reaches appendEvent.
    const error = await failure(losingProducer.notify(losingRequest));

    expect(error).toBeInstanceOf(NotificationEventConflictError);
    expect(error).toMatchObject({
      name: 'NotificationEventConflictError', code: 'NOTIFICATION_EVENT_CONFLICT', eventId: 'event-1',
    });

    const winner = await store.readEvent({ scope, eventId: 'event-1' });
    expect(winner).not.toBeNull();
    const [losingDigest, winningDigest] = digest.tokens;
    expect(losingDigest).toBeDefined();
    expect(winningDigest).toBeDefined();
    expect(losingDigest).not.toBe(winningDigest);
    expect(winner!.digest).toBe(winningDigest);
    // The port really handed back the stored winner, and that digest is not the losing request's.
    expect(handedBack).toEqual(winner);
    expect(handedBack!.digest).not.toBe(losingDigest);

    const page = await store.listInbox({ scope, limit: 10, cursor: null });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({ eventId: 'event-1', itemId: winner!.itemId, title: 'New comment' });
    expect(await store.readEvent({ scope, eventId: 'event-1' })).toEqual(winner);

    // An exact retry of the winning request still replays the single unchanged winner.
    const retried = await winningProducer.notify(winningRequest);
    expect(retried).toEqual({ itemId: winner!.itemId, eventId: 'event-1', replayed: true });
    expect((await store.listInbox({ scope, limit: 10, cursor: null })).items).toHaveLength(1);
  });
});
