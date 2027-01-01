import assert from 'node:assert/strict';
import test from 'node:test';
import { createProviderRegistry } from '@jini-ai/core';
import { defineProviderContribution } from '@jini-ai/agent-plugins/lifecycle';
import { calendarSourceContribution } from '../lib/event-source.mjs';
import list from '../tools/list-events.mjs';
import get from '../tools/get-event.mjs';

const source = { id: 'reminders', module: 'providers/event-source.mjs', label: 'Reminders' };
const raw = JSON.stringify({ schemaVersion: 1, sources: [source] });

test('an opted-in calendar loads another source with only its host bindings', async () => {
  const store = { async listByRange() { return []; } };
  const base = { defineProviderContribution, store };
  assert.equal(calendarSourceContribution(base).parse({ raw }).ok, false);
  const loader = calendarSourceContribution({ ...base, sourceContext: ({ pluginId, id }) => ({ pluginId, id }) });
  const parsed = loader.parse({ raw });
  assert.equal(parsed.ok, true);
  const range = { start: '2026-12-20T00:00:00Z', end: '2026-12-21T00:00:00Z', timeZone: 'UTC' };
  const loaded = await loader.load({
    descriptor: parsed.descriptors[0], plugin: { pluginId: 'tasks' },
    importModule: async () => ({ exported(bindings) {
      assert.deepEqual(bindings, { pluginId: 'tasks', id: 'reminders' });
      return { id: 'reminders', async list() {
        return [{ id: 'a', title: 'Visit', start: range.start, allDay: false, href: '/tasks/a', etag: 'hidden' }];
      } };
    } }),
  });
  const eventSourceRegistry = createProviderRegistry({ contract: 'calendar.event-source' });
  eventSourceRegistry.register({ definition: loaded.definition });
  const workspace = { store, eventSourceRegistry, timeZone: 'UTC' };
  const { events } = await list.withWorkspace(workspace).invoke({ input: { range } });
  const [event] = events;
  assert.equal(event.sourceLabel, 'Reminders');
  assert.equal(event.href, '/tasks/a');
  assert.equal(event.readOnly, true);
  assert.equal('etag' in event, false);
  const input = { eventId: 'a', sourceId: 'reminders', range };
  assert.deepEqual(await get.withWorkspace(workspace).invoke({ input }), { event });
});
