import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAgentRunHandler, createReminderHandler } from '../lib/handlers.mjs';
import create from '../tools/create.mjs';

test('a reminder produces ahead content and records its late delivery without approval', async () => {
  const reminder = createReminderHandler();
  assert.equal(reminder.creationApproval, 'none');
  const input = { text: 'Send content' };
  assert.deepEqual(reminder.aheadContent(input), { title: 'Reminder', body: input.text });
  const entries = [];
  const { completion } = reminder.start({
    routine: { schedule: { timezone: 'UTC' } },
    input, catchUp: true, slotAt: Date.UTC(2026, 11, 20, 9), entry: line => entries.push(line),
  });
  const outcome = await completion;
  assert.match(outcome.notify.text, /^Send content \(was due at Dec 20, 2026, 9:00 AM\)$/);
  assert.deepEqual(entries, [{ level: 'info', text: outcome.notify.text }]);
});

test('a judged job with no verdict fails without a notification', async () => {
  const handler = createAgentRunHandler({ startRun: () => ({ completion: Promise.resolve({ text: 'Done' }) }) });
  const outcome = await handler.start({ input: { notifyWhen: 'judged' } }).completion;
  assert.deepEqual(outcome, {
    status: 'failed', errorCode: 'ROUTINE_VERDICT_MISSING',
    error: 'ROUTINE_VERDICT_MISSING: expected a final JSON object with boolean notify and string text',
  });
});

test('the reminder shortcut preserves the requested instant in the workspace zone', async () => {
  const tool = create.withWorkspace({ scheduler: { create: draft => draft }, timeZone: 'America/Los_Angeles' });
  const result = await tool.invoke({ input: { remind: { text: 'Send content', at: '2026-12-20T09:00:00-08:00' } } });
  assert.deepEqual(result, {
    name: 'Send content', job: { kind: 'reminder', input: { text: 'Send content' } },
    schedule: { kind: 'once', at: Date.UTC(2026, 11, 20, 17), timezone: 'America/Los_Angeles' },
    missedRun: 'catch-up-one', delivery: { channels: ['desktop'], severity: 'normal' },
  });
});

test('an anchored reminder resolves and follows event moves and deletion', async () => {
  const { bindReminderAnchors } = await import('../lib/anchors.mjs');
  const anchor = { source: 'calendar', id: 'dentist', offsetMs: -900_000 };
  const startAt = Date.UTC(2026, 11, 21, 16);
  const tool = create.withWorkspace({
    scheduler: { create: draft => draft }, timeZone: 'America/New_York',
    resolveAnchor: async requested => { assert.deepEqual(requested, anchor); return startAt; },
  });
  const draft = await tool.invoke({ input: { remind: { text: 'Dentist', anchor } } });
  assert.equal(draft.schedule.at, startAt - 900_000);
  let listener;
  const calls = [];
  bindReminderAnchors({
    subscribe: receive => { listener = receive; },
    listAnchored: async event => {
      assert.deepEqual(event, { source: 'calendar', id: 'dentist' });
      return [{ id: 'reminder', revision: 7, ...draft }];
    },
    move: (...args) => calls.push(args), cancel: (...args) => calls.push(args), report: assert.fail,
  });
  await listener({ type: 'calendar.event.changed', id: 'dentist', startAt: startAt + 3_600_000 });
  await listener({ type: 'calendar.event.deleted', id: 'dentist' });
  assert.deepEqual(calls, [
    ['reminder', { ...draft.schedule, at: startAt + 2_700_000 }, { expectedRevision: 7 }],
    ['reminder', { expectedRevision: 7, note: 'Event deleted' }],
  ]);
});

test('the calendar source shows timed entries and collapses a dense cadence by day', async () => {
  const { createSchedulerEventSource } = await import('../providers/event-source.mjs');
  const start = Date.UTC(2026, 11, 20, 15);
  const source = createSchedulerEventSource({ occurrences: async () => [
    { id: 'once', name: 'Dentist', at: start, nextAt: null },
    { id: 'dense', name: 'Check mail', at: start, nextAt: start + 3_600_000 },
    { id: 'dense', name: 'Check mail', at: start + 3_600_000, previousAt: start },
  ] });
  const result = await source.list({ timeZone: 'America/New_York' });
  assert.deepEqual(result.map(event => [event.scheduleId, event.start, event.allDay, event.readOnly]), [
    ['dense', '2026-12-20', true, true], ['once', '2026-12-20T15:00:00.000Z', false, true],
  ]);
});

test('plugin loading accepts all scheduler descriptors', async () => {
  const { readFile } = await import('node:fs/promises');
  const { parseAgentPluginToolsFile } = await import('@jini-ai/agent-plugins/lifecycle/tools');
  const raw = await readFile(new URL('../jini-agent-tools.json', import.meta.url), 'utf8');
  const result = parseAgentPluginToolsFile({ raw });
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(result.descriptors.map(tool => tool.name), [
    'scheduler_context', 'scheduler_create', 'scheduler_list', 'scheduler_history',
    'scheduler_update', 'scheduler_pause', 'scheduler_resume', 'scheduler_cancel', 'scheduler_delete',
  ]);
});

test('tool schemas accept the supported reminder shapes and reject unexpected fields', async () => {
  const { readFile } = await import('node:fs/promises');
  const { Validator } = await import('@cfworker/json-schema');
  const { tools } = JSON.parse(await readFile(new URL('../jini-agent-tools.json', import.meta.url), 'utf8'));
  const schema = new Validator(tools.find(tool => tool.name === 'scheduler_create').inputSchema, '2020-12', false);
  assert.equal(schema.validate({ remind: { text: 'Draft', at: '2030-12-22T09:00:00-05:00' } }).valid, true);
  assert.equal(schema.validate({ remind: { text: 'Dentist', anchor: { source: 'calendar', id: 'dentist', offsetMs: -900_000 } } }).valid, true);
  assert.equal(schema.validate({ remind: { text: 'Draft', at: 1, extra: true } }).valid, false);
  assert.equal(schema.validate({ remind: { text: 'Draft', at: 1 }, name: 'Mixed input' }).valid, false);
  assert.equal(schema.validate({ name: 'Host job', schedule: { kind: 'hourly', minute: 5 },
    job: { kind: 'host.custom', input: { host: 'value' } } }).valid, true);
});

test('every declared tool runs its scheduler operation, and writes name what they affect', async () => {
  const { readFile } = await import('node:fs/promises');
  const { tools } = JSON.parse(await readFile(new URL('../jini-agent-tools.json', import.meta.url), 'utf8'));
  const calls = [];
  const row = { id: 'job', name: 'Morning brief', schedule: { kind: 'hourly', minute: 5 } };
  const scheduler = new Proxy({}, {
    get: (_target, method) => async input => {
      calls.push([method, input]);
      return method === 'get' ? row : { method };
    },
  });
  const draft = { name: 'Morning brief', schedule: row.schedule, job: { kind: 'reminder', input: { text: 'Brief' } } };
  const inputs = { context: {}, create: draft, list: {}, history: {}, update: { id: 'job', patch: { name: 'Brief' } },
    pause: { id: 'job' }, resume: { id: 'job' }, cancel: { id: 'job', runId: 'run' }, delete: { id: 'job' } };
  assert.deepEqual(tools.map(tool => tool.name), Object.keys(inputs).map(key => `scheduler_${key}`));
  for (const { name, module, effect } of tools) {
    const key = name.slice('scheduler_'.length);
    const tool = (await import(new URL(`../${module}`, import.meta.url))).default.withWorkspace({ scheduler, timeZone: 'UTC' });
    calls.length = 0;
    const result = await tool.invoke({ input: inputs[key] });
    // `context` reports the registered job types; every other tool passes its input straight through.
    if (key === 'context') assert.deepEqual(result.handlers, { method: 'handlers' });
    else assert.deepEqual(calls, [[key === 'delete' ? 'cancel' : key, inputs[key]]]);
    assert.equal(typeof tool.describeAffectedResources, effect === 'read' ? 'undefined' : 'function', name);
    if (effect === 'read') continue;
    const expected = key === 'update' ? 'Brief' : 'Morning brief';
    assert.match((await tool.describeAffectedResources({ input: inputs[key] }))[0], new RegExp(`^${expected}, hourly at :05 `), name);
  }
});

test('a tool without a workspace scheduler says so', async () => {
  const list = (await import('../tools/list.mjs')).default;
  assert.equal((await list.invoke({ input: {} })).error, 'SCHEDULER_UNAVAILABLE');
});

test('only deleting is destructive, and stopping a run cannot delete a schedule', async () => {
  const { readFile } = await import('node:fs/promises');
  const { tools } = JSON.parse(await readFile(new URL('../jini-agent-tools.json', import.meta.url), 'utf8'));
  assert.deepEqual(tools.filter(tool => tool.effect === 'destructive').map(tool => tool.name), ['scheduler_delete']);
  const cancel = (await import('../tools/cancel.mjs')).default;
  const tool = cancel.withWorkspace({ scheduler: { cancel: assert.fail } });
  assert.equal((await tool.invoke({ input: { id: 'job' } })).error, 'ROUTINE_RUN_ID_REQUIRED');
});

test('new-match agent runs request a structured report and keep a stable key across different titles', async () => {
  let title = 'First title';
  const handler = createAgentRunHandler({ startRun: ({ input }) => {
    assert.match(input.prompt, /Return a final JSON object/);
    return { completion: Promise.resolve({ text: JSON.stringify({ text: 'Found a match', matches: [{ title, key: 'stable-id' }] }) }) };
  } });
  const context = { routine: { delivery: { notify: 'new-match' } }, input: { prompt: 'Check for updates', notifyWhen: 'always' } };
  const first = await handler.start(context).completion;
  title = 'Changed title';
  const next = await handler.start(context).completion;
  assert.equal(first.status, 'succeeded');
  assert.match(first.matches[0].key, /^[a-f0-9]{64}$/);
  assert.deepEqual(next.matches, [{ key: first.matches[0].key, title }]);
  assert.equal(context.input.prompt, 'Check for updates');
});

test('a malformed match report fails and a provider failure keeps its notice', async () => {
  const context = { routine: { delivery: { notify: 'new-match' } }, input: { prompt: 'Check for updates', notifyWhen: 'always' } };
  const malformed = createAgentRunHandler({ startRun: () => ({ completion: Promise.resolve({ text: '{}' }) }) });
  assert.equal((await malformed.start(context).completion).errorCode, 'ROUTINE_MATCHES_INVALID');
  const failure = { status: 'failed', notify: { text: 'Could not check for updates' } };
  const failed = createAgentRunHandler({ startRun: () => ({ completion: Promise.resolve(failure) }) });
  assert.deepEqual(await failed.start(context).completion, failure);
});
