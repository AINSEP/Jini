import assert from 'node:assert/strict';
import test from 'node:test';
import { defineProviderContribution } from '@jini-ai/agent-plugins/lifecycle';
import { calendarSourceContribution } from '../lib/event-source.mjs';
import createSource from '../providers/event-source.mjs';
import { installedCalendar, workspace, range, zone } from './calendar-harness.mjs';

test('installed provider uses the existing loader and only exposes source fields', async (t) => {
  const { lifecycle, workspaceId } = await installedCalendar(t);
  const { store } = workspace();
  const event = { title: 'Holiday', start: '2026-03-08', end: '2026-03-09', allDay: true, timeZone: 'Asia/Tokyo' };
  const { id } = await store.create({ event });
  const definition = calendarSourceContribution({ defineProviderContribution, store });
  const loaded = await lifecycle.loadPluginContributions({ workspaceId, definition });
  assert.deepEqual(loaded.refusals, []);
  const [entry] = loaded.items;
  assert.equal(entry.contract, 'calendar.event-source');
  assert.equal(entry.definition.id, 'workspace_calendar');
  const source = entry.definition.provider;
  assert.deepEqual(Object.keys(source), ['id', 'list', 'get']);
  assert.equal(source.id, 'workspace-calendar');
  assert.deepEqual(await source.get({ id }), { id, ...event });
  assert.equal(await source.get({ id: 'missing-event' }), null);
  const request = {
    start: '2026-03-09T00:00Z',
    end: '2026-03-09T03:00Z',
    signal: new AbortController().signal,
  };
  assert.deepEqual(await source.list({ ...request, timeZone: zone }), [{ id, ...event }]);
  assert.deepEqual(await source.list({ ...request, timeZone: 'UTC' }), []);
});

test('abort signal is forwarded and a malformed entry produces only a safe reason', async () => {
  const signal = new AbortController().signal;
  const errors = [];
  const good = { id: 'a', title: 'ok', start: range.start, end: range.end, allDay: false };
  const store = {
    async listByRange(input) {
      assert.equal(input.signal, signal);
      return [null, { ...good, title: '/private', start: 'invalid' }, { ...good, etag: 'secret' }];
    },
  };
  const source = createSource({ store, onOmitted: (value) => errors.push(value) });
  assert.deepEqual(await source.list({ ...range, signal }), [good]);
  assert.deepEqual(errors, [{ reason: 'INVALID_EVENT' }, { reason: 'INVALID_EVENT' }]);
  await assert.rejects(source.list({ ...range, signal: AbortSignal.abort() }), { name: 'AbortError' });
});

test('source hooks refuse broken declarations and throwing factories without exposing details', () => {
  const hooks = calendarSourceContribution({ defineProviderContribution: input => input, ...workspace() });
  for (const raw of ['{', 'null', '{"schemaVersion":1,"sources":[null]}']) {
    assert.deepEqual(hooks.parse({ raw }), { ok: false, reason: 'Invalid calendar sources' });
  }
  assert.deepEqual(hooks.validate({ exported() { throw new Error('private'); } }),
    { ok: false, reason: 'Calendar provider failed to initialize' });
});

test('the provider loader refuses a failed factory instead of registering its error', async () => {
  const definition = calendarSourceContribution({ defineProviderContribution, ...workspace() });
  const result = await definition.load({
    plugin: { pluginId: 'calendar' },
    descriptor: { id: 'workspace_calendar', module: 'providers/event-source.mjs' },
    importModule: async () => ({ exported() { throw new Error('private'); } }),
  });
  assert.match(result, /Calendar provider failed to initialize/);
  assert.doesNotMatch(result, /private/);
});

test('calendar mutations publish changes after commit with an event identity', async () => {
  const { createCalendarStore } = await import('../lib/store.mjs');
  const events = [];
  const store = createCalendarStore({ newId: () => 'dentist', publish: async change => {
    events.push({ change, saved: await store.get({ id: change.id }) });
  } });
  const created = await store.create({
    event: { title: 'Dentist', start: '2026-12-21T14:00Z', end: '2026-12-21T15:00Z', allDay: false, timeZone: 'UTC' },
  });
  const updated = await store.update({ id: created.id, etag: created.etag,
    event: { start: '2026-12-21T15:00Z', end: '2026-12-21T16:00Z' } });
  await store.delete({ id: updated.id, etag: updated.etag });
  assert.deepEqual(events, [
    { change: { type: 'calendar.event.changed', id: 'dentist', event: created }, saved: created },
    { change: { type: 'calendar.event.changed', id: 'dentist', event: updated }, saved: updated },
    { change: { type: 'calendar.event.deleted', id: 'dentist', etag: '3' }, saved: undefined },
  ]);
});
