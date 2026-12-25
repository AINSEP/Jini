import { describe, expect, it } from 'vitest';
import {
  createInMemoryNotificationsStore, createSyntheticClock, createSyntheticEventDigest,
  createSyntheticIdGenerator, createSyntheticNotificationsFixture, createSyntheticTemplateSource,
} from '../testing/index.js';
import { createNotificationProducer, createNotificationsClient, visibleInboxItems } from '../core/index.js';
import type { NotificationEventDigest, NotificationScope, NotificationTemplateSource, NotifyRequest } from '../core/index.js';
import type { SyntheticNotificationsFixture } from '../testing/index.js';

function notify(fixture: SyntheticNotificationsFixture, overrides: Partial<NotifyRequest> = {}) {
  return fixture.producer.notify({
    scope: fixture.scope,
    eventId: 'event-1',
    templateId: 'welcome',
    variables: { name: 'Ada' },
    category: 'account',
    ...overrides,
  });
}

async function failure(operation: Promise<unknown>): Promise<Error> {
  try {
    await operation;
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected the operation to fail');
}

/** A standalone stack so tests can inspect the store or inject a faulty collaborator. */
function standalone(options: {
  newId?: { newId(): string };
  templates?: NotificationTemplateSource;
  digest?: NotificationEventDigest;
} = {}) {
  const store = createInMemoryNotificationsStore();
  const clock = createSyntheticClock();
  const scope: NotificationScope = { appId: 'app-1', environment: 'preview', memberId: 'member-1' };
  const producer = createNotificationProducer({
    store,
    templates: options.templates ?? createSyntheticTemplateSource(),
    digest: options.digest ?? createSyntheticEventDigest(),
    clock,
    newId: options.newId ?? createSyntheticIdGenerator(),
  });
  return { store, clock, scope, producer, client: createNotificationsClient({ store, scope, clock }) };
}

/** A producer stack whose generated ids are injected, so a padded id can be exercised directly. */
function withGeneratedId(id: string, digest?: NotificationEventDigest) {
  const store = createInMemoryNotificationsStore();
  const clock = createSyntheticClock();
  const scope: NotificationScope = { appId: 'app-1', environment: 'preview', memberId: 'member-1' };
  const producer = createNotificationProducer({
    store,
    templates: createSyntheticTemplateSource(),
    digest: digest ?? createSyntheticEventDigest(),
    clock,
    newId: { newId: () => id },
  });
  return { store, clock, scope, producer, client: createNotificationsClient({ store, scope, clock }) };
}

describe('notifications producer and member client', () => {
  it('returns the first result for an exact replay after intervening reads and preference writes', async () => {
    const fixture = createSyntheticNotificationsFixture();
    const first = await notify(fixture);

    await fixture.client.listInbox();
    const preferences = await fixture.client.getPreferences();
    await fixture.client.setPreferences({ value: { inbox: { unreadOnly: true } }, expectedRevision: preferences.revision });

    const second = await notify(fixture);
    expect(second).toEqual({ ...first, replayed: true });
    expect((await fixture.client.listInbox()).items).toHaveLength(1);
  });

  it('refuses a conflicting reuse of an event id and writes nothing', async () => {
    const fixture = createSyntheticNotificationsFixture();
    const first = await notify(fixture);

    const error = await failure(notify(fixture, { templateId: 'comment', variables: { author: 'Grace', subject: 'design notes' } }));
    expect(error).toMatchObject({ name: 'NotificationEventConflictError', code: 'NOTIFICATION_EVENT_CONFLICT', eventId: 'event-1' });
    const page = await fixture.client.listInbox();
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({ itemId: first.itemId, title: 'Welcome' });
  });

  it('settles one concurrent replay without a duplicate item', async () => {
    const fixture = createSyntheticNotificationsFixture();
    const settled = await Promise.allSettled([notify(fixture), notify(fixture)]);
    expect(settled.every(result => result.status === 'fulfilled')).toBe(true);
    const receipts = settled.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
    expect(new Set(receipts.map(receipt => receipt.itemId)).size).toBe(1);
    expect(receipts.map(receipt => receipt.replayed).sort()).toEqual([false, true]);
    expect((await fixture.client.listInbox()).items).toHaveLength(1);
  });

  it('stores only an opaque event digest, never unused raw variables, in rows or receipts', async () => {
    const { store, scope, producer, client } = standalone();
    await producer.notify({
      scope, eventId: 'event-1', templateId: 'welcome', variables: { name: 'Ada', token: 'super-secret-value' }, category: 'account',
    });
    const event = await store.readEvent({ scope, eventId: 'event-1' });
    expect(event).not.toBeNull();
    expect(JSON.stringify(event)).not.toContain('super-secret-value');
    expect(JSON.stringify(await client.listInbox())).not.toContain('super-secret-value');
    const replay = await producer.notify({
      scope, eventId: 'event-1', templateId: 'welcome', variables: { name: 'Ada', token: 'super-secret-value' }, category: 'account',
    });
    expect(JSON.stringify(replay)).not.toContain('super-secret-value');
  });

  it('refuses a digest that returns its own input', async () => {
    const { scope, producer } = standalone({ digest: { digest: ({ text }) => text } });
    const refused = await failure(producer.notify({ scope, eventId: 'event-1', templateId: 'welcome', variables: { name: 'Ada' }, category: 'account' }));
    expect(refused).toMatchObject({ name: 'NotificationInputError', code: 'NOTIFICATION_INPUT_INVALID' });
  });

  it('returns frozen snapshots, so a caller cannot corrupt stored rows or receipts', async () => {
    const fixture = createSyntheticNotificationsFixture();
    const receipt = await notify(fixture);
    const row = (await fixture.client.listInbox()).items[0]!;

    expect(Object.isFrozen(row)).toBe(true);
    expect(Object.isFrozen(receipt)).toBe(true);
    expect(() => { (row as { readAt: string | null }).readAt = 'tampered'; }).toThrow(TypeError);
    expect(() => { (receipt as { itemId: string }).itemId = 'tampered'; }).toThrow(TypeError);
    expect((await fixture.client.listInbox()).items[0]).toMatchObject({ itemId: receipt.itemId, readAt: null });
  });

  it('marks an item read once and repeats the first timestamp idempotently', async () => {
    const fixture = createSyntheticNotificationsFixture();
    await notify(fixture);
    const [item] = (await fixture.client.listInbox()).items;
    const first = await fixture.client.markRead({ itemId: item!.itemId });

    fixture.clock.advance(60_000);
    const second = await fixture.client.markRead({ itemId: item!.itemId });

    expect(first.changed).toBe(true);
    expect(Object.isFrozen(first)).toBe(true);
    expect(second).toEqual({ itemId: item!.itemId, readAt: first.readAt, changed: false });
    const [stored] = (await fixture.client.listInbox()).items;
    expect(stored!.readAt).toBe(first.readAt);
  });

  it('refuses inherited template and variable names through the module refusal', async () => {
    const fixture = createSyntheticNotificationsFixture();
    const inheritedTemplate = await failure(notify(fixture, { templateId: 'toString' }));
    expect(inheritedTemplate).toMatchObject({ name: 'NotificationTemplateError', code: 'NOTIFICATION_TEMPLATE_FAILED' });

    const { scope, producer } = standalone({
      templates: createSyntheticTemplateSource({ usesInherited: { title: 'x', body: '{{toString}}' } }),
    });
    const inheritedVariable = await failure(producer.notify({ scope, eventId: 'event-1', templateId: 'usesInherited', category: 'account' }));
    expect(inheritedVariable).toMatchObject({ name: 'NotificationTemplateError' });
  });

  it('refuses an empty render before writing', async () => {
    const { scope, producer, client } = standalone({
      templates: createSyntheticTemplateSource({ empty: { title: '', body: 'body' } }),
    });
    const emptyRender = await failure(producer.notify({ scope, eventId: 'event-empty', templateId: 'empty', category: 'account' }));
    expect(emptyRender).toMatchObject({ name: 'NotificationTemplateError' });
    expect((await client.listInbox()).items).toHaveLength(0);
  });

  it('refuses a colliding item id instead of replacing the existing item', async () => {
    const { scope, producer, client } = standalone({ newId: { newId: () => 'same-id' } });
    await producer.notify({ scope, eventId: 'event-a', templateId: 'welcome', variables: { name: 'Ada' }, category: 'account' });
    const collision = await failure(producer.notify({ scope, eventId: 'event-b', templateId: 'welcome', variables: { name: 'Grace' }, category: 'account' }));
    expect(collision).toMatchObject({ name: 'NotificationIdCollisionError', code: 'NOTIFICATION_ID_COLLISION' });
    const page = await client.listInbox();
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({ eventId: 'event-a', body: 'Hello Ada, your inbox is ready.' });
  });

  it('canonicalizes a padded generated id in the row, receipt and mark-read', async () => {
    const { scope, producer, client, store } = withGeneratedId('  spaced-id  ');
    const receipt = await producer.notify({ scope, eventId: 'event-1', templateId: 'welcome', variables: { name: 'Ada' }, category: 'account' });
    expect(receipt.itemId).toBe('spaced-id');
    // The stored row, the event record and the receipt all carry the accepted id, never the raw pad.
    expect((await store.readEvent({ scope, eventId: 'event-1' }))?.itemId).toBe('spaced-id');
    const [item] = (await client.listInbox()).items;
    expect(item).toMatchObject({ itemId: 'spaced-id' });
    // The emitted id is addressable: mark-read resolves it rather than returning not-found.
    const read = await client.markRead({ itemId: receipt.itemId });
    expect(read).toMatchObject({ itemId: 'spaced-id', changed: true });
  });

  it('keeps paginated ordering stable for canonicalized ids', async () => {
    const store = createInMemoryNotificationsStore();
    const clock = createSyntheticClock();
    const scope: NotificationScope = { appId: 'app-1', environment: 'preview', memberId: 'member-1' };
    let next = 0;
    const padded = ['  b-id  ', ' a-id ', 'c-id  '];
    const producer = createNotificationProducer({
      store, templates: createSyntheticTemplateSource(), digest: createSyntheticEventDigest(), clock,
      newId: { newId: () => padded[next++]! },
    });
    for (let index = 0; index < padded.length; index += 1) {
      await producer.notify({ scope, eventId: `event-${index}`, templateId: 'welcome', variables: { name: `m-${index}` }, category: 'account' });
    }
    const client = createNotificationsClient({ store, scope, clock });
    // Newest insertion first, keyed by the canonical id (string order would put a-id first).
    const first = await client.listInbox({ limit: 2 });
    expect(first.items.map(item => item.itemId)).toEqual(['c-id', 'a-id']);
    const rest = await client.listInbox({ limit: 2, cursor: first.nextCursor });
    expect(rest.items.map(item => item.itemId)).toEqual(['b-id']);
    expect(rest.nextCursor).toBeNull();
  });

  it('preserves an opaque padded digest across replay through the producer and fake store', async () => {
    const seen: string[] = [];
    const opaque: NotificationEventDigest = {
      digest: ({ text }) => { seen.push(text); return `  token:${text.length}  `; },
    };
    const { scope, producer, store, client } = withGeneratedId('item-1', opaque);
    const request = { scope, eventId: 'event-1', templateId: 'welcome', variables: { name: 'Ada' }, category: 'account' };
    const first = await producer.notify(request);
    const returned = opaque.digest({ text: seen[0]! });
    // The exact nonblank bytes are persisted, not a trimmed copy.
    expect((await store.readEvent({ scope, eventId: 'event-1' }))?.digest).toBe(returned);
    expect(returned.trim()).not.toBe(returned);
    const replay = await producer.notify(request);
    expect(replay).toEqual({ ...first, replayed: true });
    expect((await client.listInbox()).items).toHaveLength(1);
  });

  it('refuses a blank digest but keeps a padded one, unlike the identity refusal', async () => {
    const { scope, producer } = standalone({ digest: { digest: () => '   ' } });
    const blank = await failure(producer.notify({ scope, eventId: 'event-1', templateId: 'welcome', variables: { name: 'Ada' }, category: 'account' }));
    expect(blank).toMatchObject({ name: 'NotificationInputError', code: 'NOTIFICATION_INPUT_INVALID' });
  });

  it('persists the accepted canonical id for a direct appendEvent with a padded id', async () => {
    const { store, scope, client } = standalone();
    const appended = await store.appendEvent({
      scope,
      eventId: 'event-1',
      digest: 'opaque-digest',
      item: {
        itemId: '  padded-id  ', eventId: 'event-1', category: 'account',
        title: 'Title', body: 'Body', createdAt: '2026-01-15T12:00:00.000Z', readAt: null,
      },
    });
    // The receipt, the listed row and the stored event agree on the canonical id.
    expect(appended.event.itemId).toBe('padded-id');
    expect((await store.readEvent({ scope, eventId: 'event-1' }))?.itemId).toBe('padded-id');
    const [item] = (await client.listInbox()).items;
    expect(item).toMatchObject({ itemId: 'padded-id' });
    // Addressable: mark-read on the accepted id resolves instead of returning not-found.
    expect(await client.markRead({ itemId: 'padded-id' })).toMatchObject({ itemId: 'padded-id', changed: true });
  });
});

describe('notification preferences', () => {
  it('compares and updates the revision in one operation and refuses a stale write', async () => {
    const fixture = createSyntheticNotificationsFixture();
    const initial = await fixture.client.getPreferences();
    expect(initial).toMatchObject({ revision: 0, inbox: { unreadOnly: false } });

    const saved = await fixture.client.setPreferences({ value: { inbox: { unreadOnly: true } }, expectedRevision: 0 });
    expect(saved).toMatchObject({ revision: 1, inbox: { unreadOnly: true } });

    const stale = await failure(fixture.client.setPreferences({ value: { inbox: { unreadOnly: false } }, expectedRevision: 0 }));
    expect(stale).toMatchObject({ name: 'RecordVersionConflictError', code: 'VERSION_CONFLICT', expectedVersion: 0, currentVersion: 1 });
    expect(await fixture.client.getPreferences()).toMatchObject({ revision: 1, inbox: { unreadOnly: true } });
  });

  it('validates a value before it can report or consume a revision', async () => {
    const fixture = createSyntheticNotificationsFixture();
    const invalid = await failure(fixture.client.setPreferences({
      value: { inbox: { unreadOnly: 'yes' } } as never,
      expectedRevision: 0,
    }));
    expect(invalid).toMatchObject({ name: 'NotificationInputError' });
    expect((await fixture.client.getPreferences()).revision).toBe(0);
  });

  it('lets exactly one of two concurrent writers holding the same revision win', async () => {
    const fixture = createSyntheticNotificationsFixture();
    const secondWriter = fixture.clientFor({});
    const settled = await Promise.allSettled([
      fixture.client.setPreferences({ value: { inbox: { unreadOnly: true } }, expectedRevision: 0 }),
      secondWriter.setPreferences({ value: { inbox: { unreadOnly: false } }, expectedRevision: 0 }),
    ]);
    expect(settled.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    const rejected = settled.find(result => result.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ name: 'RecordVersionConflictError', code: 'VERSION_CONFLICT' });
    expect((await fixture.client.getPreferences()).revision).toBe(1);
  });
});

describe('unread-only presentation', () => {
  it('filters read items only when the persisted preference asks for it', async () => {
    const fixture = createSyntheticNotificationsFixture();
    const first = await notify(fixture);
    const second = await notify(fixture, { eventId: 'event-2', variables: { name: 'Grace' } });
    await fixture.client.markRead({ itemId: first.itemId });

    const page = await fixture.client.listInbox();
    const preferences = await fixture.client.getPreferences();
    expect(visibleInboxItems({ page, preferences })).toHaveLength(2);
    expect(visibleInboxItems({ page, preferences: { ...preferences, inbox: { unreadOnly: true } } }).map(item => item.itemId))
      .toEqual([second.itemId]);
  });
});

it.each([null, undefined])('rejects a missing preference value (%s) before consuming a revision', async value => {
  const { client } = createSyntheticNotificationsFixture();

  await expect(client.setPreferences({ value: value as never, expectedRevision: 0 }))
    .rejects.toMatchObject({ name: 'NotificationInputError', code: 'NOTIFICATION_INPUT_INVALID' });
  expect(await client.getPreferences()).toEqual({ revision: 0, inbox: { unreadOnly: false } });
});
