import { describe, expect, it } from 'vitest';
import { createSyntheticNotificationsFixture } from '../testing/index.js';
import { NotificationNotFoundError } from '../core/index.js';
import type { SyntheticNotificationsFixture } from '../testing/index.js';

async function failure(operation: Promise<unknown>): Promise<Error> {
  try {
    await operation;
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected the operation to fail');
}

async function notifyCount(fixture: SyntheticNotificationsFixture, count: number, prefix: string): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    await fixture.producer.notify({
      scope: fixture.scope,
      eventId: `${prefix}-${index}`,
      templateId: 'welcome',
      variables: { name: `member-${index}` },
      category: 'account',
    });
  }
}

describe('notification scope isolation', () => {
  it('binds the synthetic fixture to a preview partition and refuses test or live scopes', () => {
    const fixture = createSyntheticNotificationsFixture();
    expect(fixture.scope.environment).toBe('preview');
    expect(fixture.mode).toBe('preview');
    expect(() => fixture.clientFor({ environment: 'live' as never })).toThrow(/preview-only/);
    expect(() => fixture.clientFor({ environment: 'test' as never })).toThrow(/preview-only/);
    expect(() => createSyntheticNotificationsFixture({ environment: 'live' } as never)).toThrow(/preview-only/);
  });

  it('refuses a test or live producer call before any effect', async () => {
    const fixture = createSyntheticNotificationsFixture();
    const request = { eventId: 'event-1', templateId: 'welcome', variables: { name: 'Ada' }, category: 'account' };
    for (const environment of ['test', 'live'] as const) {
      // The wrapper's `notify` is async, so the refusal rejects the promise like generic notify.
      const refused = await failure(fixture.producer.notify({ ...request, scope: { ...fixture.scope, environment } }));
      expect(refused).toMatchObject({ name: 'NotificationInputError', code: 'NOTIFICATION_INPUT_INVALID' });
    }
    // No effect: neither the event id nor an item id was consumed by the refused calls.
    const accepted = await fixture.producer.notify({ ...request, scope: fixture.scope });
    expect(accepted.replayed).toBe(false);
    expect((await fixture.client.listInbox()).items).toHaveLength(1);
  });

  it('checks and forwards one normalized scope snapshot, not a re-read mutable scope', async () => {
    const fixture = createSyntheticNotificationsFixture();
    // A hostile accessor: the first read looks like preview, every later read would be live.
    let reads = 0;
    const scope = {
      appId: 'synthetic-app',
      memberId: 'synthetic-member',
      get environment() {
        reads += 1;
        return reads === 1 ? 'preview' : 'live';
      },
    } as const;
    const receipt = await fixture.producer.notify({
      scope, eventId: 'event-1', templateId: 'welcome', variables: { name: 'Ada' }, category: 'account',
    });
    expect(reads).toBe(1);
    // The store received the accepted preview partition: the item is visible to the preview client.
    expect((await fixture.client.listInbox()).items.map(item => item.itemId)).toEqual([receipt.itemId]);
    expect(fixture.scope.environment).toBe('preview');
  });

  it('refuses another member or app with the same not-found answer as an absent id', async () => {
    const fixture = createSyntheticNotificationsFixture();
    await fixture.producer.notify({
      scope: fixture.scope, eventId: 'event-1', templateId: 'welcome', variables: { name: 'Ada' }, category: 'account',
    });
    const [item] = (await fixture.client.listInbox()).items;

    for (const choice of [{ memberId: 'other-member' }, { appId: 'other-app' }]) {
      const client = fixture.clientFor(choice);
      expect((await client.listInbox()).items).toEqual([]);
      const foreign = await failure(client.markRead({ itemId: item!.itemId }));
      const absent = await failure(client.markRead({ itemId: 'no-such-item' }));
      expect(foreign).toBeInstanceOf(NotificationNotFoundError);
      expect(foreign).toMatchObject({ code: 'NOTIFICATIONS_NOT_FOUND' });
      expect(foreign.message.replace(item!.itemId, '<id>')).toBe(absent.message.replace('no-such-item', '<id>'));
    }
    expect((await fixture.client.listInbox()).items[0]).toMatchObject({ itemId: item!.itemId, readAt: null });
  });
});

describe('stable bounded inbox pagination', () => {
  it('orders same-millisecond items by insertion, not by string id', async () => {
    const fixture = createSyntheticNotificationsFixture();
    await notifyCount(fixture, 12, 'event');
    const page = await fixture.client.listInbox({ limit: 12 });
    // Newest insertion first: synthetic-12 … synthetic-1 (lexicographic ids would put -9 first).
    expect(page.items.map(item => item.itemId)).toEqual(
      Array.from({ length: 12 }, (_value, index) => `synthetic-${12 - index}`),
    );
  });

  it('pages by keyset without duplicates or gaps and survives an intervening newer item', async () => {
    const fixture = createSyntheticNotificationsFixture();
    await notifyCount(fixture, 5, 'event');

    const first = await fixture.client.listInbox({ limit: 2 });
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();

    fixture.clock.advance(60_000);
    await notifyCount(fixture, 1, 'newer');
    const seen = first.items.map(item => item.itemId);
    let cursor = first.nextCursor;
    while (cursor !== null) {
      const page = await fixture.client.listInbox({ limit: 2, cursor });
      seen.push(...page.items.map(item => item.itemId));
      cursor = page.nextCursor;
    }
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toHaveLength(5);
    expect((await fixture.client.listInbox()).items).toHaveLength(6);
  });

  it('refuses a cursor from another partition instead of returning a wrong page', async () => {
    const fixture = createSyntheticNotificationsFixture();
    await notifyCount(fixture, 4, 'event');
    const first = await fixture.client.listInbox({ limit: 2 });
    const otherMember = fixture.clientFor({ memberId: 'other-member' });
    const refused = await failure(otherMember.listInbox({ cursor: first.nextCursor ?? undefined }));
    expect(refused).toMatchObject({ message: expect.stringContaining('another notification scope') });
  });

  it('clamps an oversized page and refuses a malformed cursor or limit', async () => {
    const fixture = createSyntheticNotificationsFixture();
    await notifyCount(fixture, 105, 'event');

    const bounded = await fixture.client.listInbox({ limit: 10_000 });
    expect(bounded.items).toHaveLength(100);
    expect(bounded.nextCursor).not.toBeNull();

    expect(await failure(fixture.client.listInbox({ cursor: 'not-a-cursor' }))).toMatchObject({ message: expect.stringContaining('invalid cursor') });
    expect(await failure(fixture.client.listInbox({ limit: 0 }))).toMatchObject({ message: expect.stringContaining('limit') });
  });
});
