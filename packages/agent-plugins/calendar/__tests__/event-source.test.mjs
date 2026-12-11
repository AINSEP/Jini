import assert from 'node:assert/strict';
import test from 'node:test';
import { defineProviderContribution } from '@jini-ai/agent-plugins/lifecycle';
import { calendarSourceContribution } from '../lib/event-source.mjs';
import createSource from '../providers/event-source.mjs';
import { installedCalendar, workspace, range, zone } from './calendar-harness.mjs';

test('installed provider uses the existing loader and only exposes source fields', async (t) => {
  const { lifecycle, workspaceId } = await installedCalendar(t);
  const { store } = workspace();
  const event = { title: 'Holiday', start: '2026-03-08', end: '2026-03-09', allDay: true };
  const { id } = await store.create({ event });
  const definition = calendarSourceContribution({ defineProviderContribution, store });
  const loaded = await lifecycle.loadPluginContributions({ workspaceId, definition });
  assert.deepEqual(loaded.refusals, []);
  const [entry] = loaded.items;
  assert.equal(entry.contract, 'calendar.event-source');
  assert.equal(entry.definition.id, 'workspace_calendar');
  const source = entry.definition.provider;
  assert.deepEqual(Object.keys(source), ['id', 'list']);
  assert.equal(source.id, 'workspace-calendar');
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
