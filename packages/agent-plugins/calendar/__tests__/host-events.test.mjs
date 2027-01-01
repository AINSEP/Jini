import assert from 'node:assert/strict';
import test from 'node:test';
import { createProviderRegistry } from '@jini-ai/core';
import list from '../tools/list-events.mjs';
import get from '../tools/get-event.mjs';
import { renderCalendarFragment } from '../ui/fragment.mjs';

const start = '2026-12-20T10:00:00Z';
const range = { start: '2026-12-20T00:00:00Z', end: '2026-12-21T00:00:00Z', timeZone: 'UTC' };
const row = { id: 'one', title: 'Announcement', start, allDay: false, kindId: 'broadcast', label: 'Draft', href: '/records/one', etag: 'private' };

test('list and get project host events without picking up writable fields or failing with another source', async () => {
  const valid = { id: 'posts', label: 'Posts', async list() { return [row, { ...row, start: 'broken' }]; } };
  const failed = { id: 'failed', async list() { throw new Error('internal'); } };
  const local = { id: 'workspace-calendar', async list() { return [row]; } };
  const eventSourceRegistry = createProviderRegistry({ contract: 'calendar.event-source' });
  eventSourceRegistry.register({ definition: { id: 'posts', provider: valid } });
  const workspace = { timeZone: 'UTC', store: { async listByRange() { return []; } },
    eventSources: [failed, local], eventSourceRegistry };
  const input = { range, query: 'draft' };
  const result = await list.withWorkspace(workspace).invoke({ input });
  assert.deepEqual(result.unavailableSources, ['failed']);
  assert.equal(result.events.length, 1);
  const [event] = result.events;
  assert.equal(event.readOnly, true);
  assert.equal(event.sourceId, 'posts');
  assert.equal(event.kindId, 'broadcast');
  assert.equal(event.label, 'Draft');
  assert.equal(event.href, '/records/one');
  assert.equal(Object.hasOwn(event, 'etag'), false);
  // This source publishes a point in time, so the result has no end or time zone at all.
  assert.equal(Object.hasOwn(event, 'end'), false);
  assert.equal(Object.hasOwn(event, 'timeZone'), false);
  assert.deepEqual(await get.withWorkspace(workspace).invoke({ input: { eventId: event.id, sourceId: event.sourceId, range } }), { event });
});

test('host event details display the label and a same-site link, without an edit action', () => {
  const item = { ...row, note: row.label, readOnly: true };
  const render = href => renderCalendarFragment({
    date: '2026-12-20', view: 'day', today: '2026-12-20', timeZone: 'UTC',
    mode: 'host', hostSelected: item.id, hostEvents: [{ ...item, href }], events: [],
  });
  assert.match(render('/records/one'), /href="\/records\/one"/);
  assert.match(render('/records/one'), />Draft</);
  assert.doesNotMatch(render('/records/one'), /data-action="edit"/);
  assert.doesNotMatch(render('//outside.invalid/'), /href=/);
});
