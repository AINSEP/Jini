import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// These cases import the BUILT public entries (see vitest.config.ts's dist aliases), so they
// need `pnpm -r run build` first. CI builds before testing; without a build they are skipped.
const builtCore = new URL('../../../dist/notifications/core/index.js', import.meta.url);

describe.skipIf(!existsSync(builtCore))('built public entries', () => {
  it('binds the fixture to the preview partition and refuses test or live scopes', async () => {
    const { createSyntheticNotificationsFixture } = await import('@jini-ai/rn-app-modules/notifications/testing');
    const fixture = createSyntheticNotificationsFixture();
    expect(fixture.scope.environment).toBe('preview');
    expect(() => fixture.clientFor({ environment: 'live' as never })).toThrow(/preview-only/);
    expect(() => fixture.clientFor({ environment: 'test' as never })).toThrow(/preview-only/);
  });

  it('rejects a test or live producer call before any effect through the built entry', async () => {
    const { createSyntheticNotificationsFixture } = await import('@jini-ai/rn-app-modules/notifications/testing');
    const fixture = createSyntheticNotificationsFixture();
    const base = { eventId: 'event-1', templateId: 'welcome', variables: { name: 'Ada' }, category: 'account' };
    for (const environment of ['test', 'live'] as const) {
      // A rejected promise, not a synchronous throw: a JavaScript caller can await/catch it.
      const refused = await Promise.allSettled([fixture.producer.notify({ ...base, scope: { ...fixture.scope, environment } })]);
      expect(refused[0]).toMatchObject({ status: 'rejected', reason: { code: 'NOTIFICATION_INPUT_INVALID' } });
    }
    expect((await fixture.client.listInbox()).items).toHaveLength(0);
  });

  it('settles a concurrent replay through the built producer', async () => {
    const { createSyntheticNotificationsFixture } = await import('@jini-ai/rn-app-modules/notifications/testing');
    const fixture = createSyntheticNotificationsFixture();
    const request = {
      scope: fixture.scope, eventId: 'event-1', templateId: 'welcome', variables: { name: 'Ada' }, category: 'account',
    };
    const settled = await Promise.allSettled([fixture.producer.notify(request), fixture.producer.notify(request)]);
    expect(settled.every(result => result.status === 'fulfilled')).toBe(true);
    const receipts = settled.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
    expect(new Set(receipts.map(receipt => receipt.itemId)).size).toBe(1);
    expect(receipts.map(receipt => receipt.replayed).sort()).toEqual([false, true]);
    expect((await fixture.client.listInbox()).items).toHaveLength(1);
  });

  it('races a preference revision through the built client', async () => {
    const { createSyntheticNotificationsFixture } = await import('@jini-ai/rn-app-modules/notifications/testing');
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
