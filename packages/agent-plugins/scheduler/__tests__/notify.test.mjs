import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNotificationRouter } from '../notify/core.mjs';
import { createMacOSChannel } from '../notify/macos.mjs';
import { createBackgroundMode } from '../notify/background.mjs';

function harness() {
  let time = 0;
  const pending = new Map();
  const delivered = new Set();
  const calls = [];
  const rows = Array.from({ length: 10 }, (_, index) => ({
    routineId: String(index), at: 60_000 * (index + 1), channels: ['desktop'],
    title: 'Reminder', body: String(index), timezone: 'UTC', severity: 'normal',
  }));
  let denied = false;
  let stored = [];
  const channel = {
    id: 'macos', capabilities: { deliverNow: true, scheduleAhead: { maxPending: 3 }, survivesAppClosed: true, reportsDelivered: true },
    async authorization() { return denied ? 'denied' : 'granted'; },
    async list() { return { pending: [...pending.keys()], delivered: [...delivered] }; },
    async cancel(keys) { calls.push(['cancel', keys]); keys.forEach(key => pending.delete(key)); },
    async scheduleAhead(items) { calls.push(['ahead', items.map(item => item.key)]); items.forEach(item => pending.set(item.key, item)); },
    async deliver(notice) { calls.push(['deliver', notice]); delivered.add(notice.key); return { ref: notice.key }; },
  };
  const router = createNotificationRouter({ channels: [channel], groups: { desktop: ['macos'] },
    ledger: { list: () => stored, replace: (_id, entries) => { stored = entries; } },
    scheduler: { upcoming: ({ from, limit, matches }) => rows.filter(row => row.at > from && matches(row.channels)).slice(0, limit) },
    now: () => time });
  return { router, pending, delivered, calls, rows, clock: value => { time = value; }, deny: () => { denied = true; } };
}

test('ahead budget takes the earliest reminders and a zone edit only re-arms the changed entry', async () => {
  const { router, pending, calls, rows } = harness();
  await router.refresh();
  assert.deepEqual([...pending.keys()], ['0:60000', '1:120000', '2:180000']);
  rows[1].timezone = 'Europe/London';
  await router.refresh();
  assert.deepEqual(calls, [['ahead', ['0:60000', '1:120000', '2:180000']], ['ahead', ['1:120000']]]);
});

test('hand-back delivers once and a proven OS delivery is credited', async () => {
  const { router, pending, clock, calls, delivered } = harness();
  await router.refresh();
  clock(30_000);
  await router.refresh();
  assert.equal(pending.has('0:60000'), false);
  const input = { routine: { id: '0', name: 'Reminder' }, run: { slotAt: 60_000 }, text: 'Send draft',
    channels: ['desktop'], severity: 'normal' };
  await router.deliver(input);
  assert.deepEqual(await router.deliver(input), { ref: '0:60000', deliveredBy: 'macos' });
  assert.equal(calls.filter(([call]) => call === 'deliver').length, 1);
  delivered.add('1:120000');
  assert.deepEqual(await router.deliver({ ...input, routine: { ...input.routine, id: '1' }, run: { slotAt: 120_000, catchUp: true } }),
    { ref: '1:120000', deliveredBy: 'macos' });
});

test('a denied channel reports permission state and skips arming or sending', async () => {
  const { router, calls, deny } = harness();
  deny();
  await router.refresh();
  await assert.rejects(router.deliver({ routine: { id: '0', name: 'Reminder' }, run: { slotAt: 60_000 },
    text: 'Send draft', channels: ['desktop'], severity: 'normal' }), /NOTIFY_NO_CHANNEL/);
  assert.deepEqual(calls, []);
  assert.deepEqual(await router.warnings(), [{ channel: 'macos', code: 'NOTIFY_PERMISSION_DENIED',
    message: 'Notifications are disabled for macos. Enable them in your notification settings.' }]);
});

test('the macOS adapter prompts once and uses the same key for add, list and cancel', async () => {
  const pending = new Set();
  let state = 'not-determined';
  let prompts = 0;
  const channel = createMacOSChannel({ request: async (operation, payload) => {
    const value = JSON.parse(payload);
    if (operation === 'authorization') return JSON.stringify(state);
    if (operation === 'authorize') { prompts++; state = 'granted'; return 'true'; }
    if (operation === 'add') pending.add(value.key);
    if (operation === 'cancel') value.forEach(key => pending.delete(key));
    if (operation === 'list') return JSON.stringify({ pending: [...pending], delivered: [] });
    return 'null';
  } });
  const item = { key: 'routine:1000', at: 1000, timezone: 'UTC', title: 'Reminder', body: 'Draft', severity: 'normal' };
  await channel.scheduleAhead([item]);
  assert.equal(prompts, 1);
  assert.deepEqual(await channel.list(), { pending: [item.key], delivered: [] });
  await channel.cancel([item.key]);
  assert.deepEqual(await channel.list(), { pending: [], delivered: [] });
});

for (const answer of [true, false]) {
  test(`background prompt stays answered after ${answer}`, async () => {
    let stored;
    const changes = [];
    const mode = createBackgroundMode({ read: () => stored, write: value => { stored = value; }, setLoginItem: value => changes.push(value) });
    const routine = { enabled: true, job: { kind: 'agent-run' }, schedule: { kind: 'weekly' } };
    assert.equal(await mode.shouldAsk({ routine }), true);
    assert.equal(await mode.shouldAsk({ routine: { ...routine, job: { kind: 'reminder' } } }), false);
    assert.equal(await mode.shouldAsk({ routine: { ...routine, job: { kind: 'host-job' } } }), false);
    assert.equal(await mode.shouldAsk({ routine: { ...routine, schedule: { kind: 'once' } } }), false);
    await mode.record({ answer });
    assert.equal(await mode.shouldAsk({ routine }), false);
    assert.deepEqual(changes, [answer]);
  });
}

test('suspend hands a near-term reminder back to macOS and an unshown reminder delivers late', async () => {
  const { router, clock, pending, calls } = harness();
  clock(45_000);
  await router.start();
  assert.equal(pending.has('0:60000'), false);
  await router.suspend();
  assert.equal(pending.has('0:60000'), true);
  clock(80_000);
  await router.start();
  await router.deliver({ routine: { id: '0', name: 'Reminder' }, run: { slotAt: 60_000, catchUp: true },
    text: 'Send draft (was due at 9:00 AM)', channels: ['desktop'], severity: 'normal' });
  assert.deepEqual(calls.at(-1), ['deliver', {
    key: '0:60000', title: 'Reminder', body: 'Send draft (was due at 9:00 AM)', severity: 'normal', items: undefined, dueAt: 60_000,
  }]);
});
