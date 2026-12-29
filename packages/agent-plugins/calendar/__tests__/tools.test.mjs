import assert from 'node:assert/strict';
import test from 'node:test';
import { Validator } from '@cfworker/json-schema';
import {
  defineAgentPluginToolContribution,
  parseAgentPluginToolsFile,
} from '@jini-ai/agent-plugins/lifecycle/tools';
import { readFile } from 'node:fs/promises';
import { installedCalendar, workspace, range, zone } from './calendar-harness.mjs';
import {
  createAgentPluginToolProjection,
  createIssuedTokenMemories,
} from '@jini-ai/agent-plugins/lifecycle/tools';
import { createCommandValidation } from '@jini-ai/core/tool-command-validation';
import {
  buildPluginContributionToolRegistrations,
  createPluginContributionRegistry,
  pluginToolIdFor,
} from '@jini-ai/plugins/host';

const declaration = JSON.parse(await readFile(new URL('../jini-agent-tools.json', import.meta.url), 'utf8'));
const modules = new Map();
for (const { name, module } of declaration.tools) modules.set(name, (await import('../' + module)).default);
function bind(context = workspace()) {
  return (name, input = {}) =>
    modules
      .get('calendar_' + name)
      .withWorkspace(context)
      .invoke({ input });
}

test('the real parser, schema validator and executable loader accept all declared calendar tools', async (t) => {
  const parsed = parseAgentPluginToolsFile({ raw: JSON.stringify(declaration) });
  assert.equal(parsed.ok, true);
  const existingEffects = {
    calendar_list_events: 'read',
    calendar_get_event: 'read',
    calendar_create_event: 'write',
    calendar_update_event: 'write',
    calendar_delete_event: 'destructive',
    calendar_free_busy: 'read',
    calendar_find_time: 'read',
    calendar_get_source_visibility: 'read',
    calendar_set_source_visibility: 'write',
  };
  const parsedEffects = parsed.descriptors
    .filter(({ name }) => Object.hasOwn(existingEffects, name))
    .map(({ name, effect }) => [name, effect]);
  assert.deepEqual(Object.fromEntries(parsedEffects), existingEffects);
  for (const { inputSchema: schema } of parsed.descriptors) {
    assert.equal(schema.examples.length, 1);
    assert.equal(new Validator(schema, '2020-12').validate(schema.examples[0]).valid, true);
  }
  const { lifecycle, workspaceId } = await installedCalendar(t);
  const definition = defineAgentPluginToolContribution({ filename: 'jini-agent-tools.json' });
  const { items, refusals } = await lifecycle.loadPluginContributions({ workspaceId, definition });
  assert.deepEqual(refusals, []);
  assert.deepEqual(
    items.map(({ descriptor }) => descriptor.name).sort(),
    declaration.tools.map(({ name }) => name).sort()
  );
  const context = workspace();
  for (const { module, descriptor } of items) {
    const input = descriptor.inputSchema.examples[0];
    if (descriptor.effect !== 'read') assert.equal(module.describeAffectedResources({ input }).length, 1);
    const result = await module.withWorkspace(context).invoke({ input });
    if (['calendar_update_event', 'calendar_delete_event'].includes(descriptor.name))
      assert.equal(result.error, 'NOT_FOUND');
    if (descriptor.effect === 'write' && descriptor.name === 'calendar_create_event')
      assert.equal(result.event.title, input.title);
  }
});

test('workspace today, list filter, moves, switches, etag conflicts and deletion', async () => {
  const call = bind();
  const { event } = await call('create_event', {
    title: 'Review',
    start: '2026-03-08T09:30',
    location: 'Room A',
  });
  assert.equal(event.end, '2026-03-08T17:30:00.000Z');
  assert.equal(event.timeZone, zone);
  const day = await call('create_event', { title: 'Off', start: '2026-03-09' });
  assert.equal(day.event.end, '2026-03-10');
  assert.deepEqual((await call('list_events')).events, [event]);
  assert.deepEqual((await bind()('list_events')).events, []);
  assert.deepEqual((await call('list_events', { query: 'ROOM', limit: 1 })).events, [event]);
  assert.deepEqual((await call('list_events', { query: 'unknown' })).events, []);
  assert.equal(
    (await call('list_events', { range: { ...range, end: '2026-04-28T08:00Z' } })).error,
    'INVALID_RANGE'
  );
  const ref = { eventId: event.id, etag: event.etag, currentTitle: 'Review', currentStart: event.start };
  assert.equal((await call('delete_event', { ...ref, currentTitle: 'Other' })).error, 'EVENT_MISMATCH');
  assert.equal((await call('update_event', { ...ref, title: 'x', currentStart: '2026-03-08T10:00:00.000Z' })).error, 'EVENT_MISMATCH');
  const moved = await call('update_event', { ...ref, start: '2026-03-09T10:00' });
  assert.equal(moved.event.end, '2026-03-09T18:00:00.000Z');
  assert.equal((await call('update_event', { ...ref, title: 'stale' })).error, 'CHANGED');
  const changed = await call('update_event', {
    ...ref,
    etag: moved.event.etag,
    currentStart: moved.event.start,
    start: '2026-03-09',
    end: '2026-03-10',
    allDay: true,
  });
  assert.equal(changed.event.allDay, true);
  assert.equal((await call('delete_event', { eventId: event.id })).error, 'INVALID_INPUT');
  assert.deepEqual(await call('delete_event', { ...ref, etag: changed.event.etag, currentStart: changed.event.start }),
    { deleted: true, etag: '4', deletedAt: '2026-03-09T03:00:00.000Z' });
  assert.equal((await call('get_event', { eventId: event.id })).error, 'NOT_FOUND');
});

test('creates, expands and moves a recurring event in fixed UTC offsets', async () => {
  const call = bind({ ...workspace(), timeZone: '+02:00' });
  const recurrence = { timing: { kind: 'daily', time: '09:00' }, timeZone: '+02:00' };
  const { event } = await call('create_event', { title: 'Review', start: '2026-03-07T09:00', recurrence });
  assert.deepEqual([event.timeZone, event.start], ['+02:00', '2026-03-07T07:00:00.000Z']);
  const range = { start: '2026-03-07T00:00:00+02:00', end: '2026-03-10T00:00:00+02:00', timeZone: '+02:00' };
  const listed = await call('list_events', { range });
  assert.deepEqual(listed.events.map(row => row.start), [
    '2026-03-07T07:00:00.000Z', '2026-03-08T07:00:00.000Z', '2026-03-09T07:00:00.000Z',
  ]);

  const originalStart = listed.events[1].originalStart;
  const ref = { eventId: event.id, etag: event.etag, scope: 'occurrence', occurrenceStart: originalStart,
    currentTitle: event.title, currentStart: originalStart };
  const changed = await call('update_event', { ...ref, start: '2026-03-08T10:00', timeZone: '-03:30' });
  assert.deepEqual([changed.event.timeZone, changed.event.start, changed.event.end],
    ['-03:30', '2026-03-08T13:30:00.000Z', '2026-03-08T14:30:00.000Z']);
  assert.deepEqual(await call('create_event', { title: 'Invalid', start: '2026-03-07T09:00', timeZone: '+02:60' }),
    { error: 'INVALID_TIME_ZONE' });
});

test('lookup uses original start and removal of recurrence leaves a single master', async () => {
  const call = bind();
  const recurrence = { timing: { kind: 'daily', time: '09:00' }, timeZone: zone };
  const { event } = await call('create_event', { title: 'Daily', start: '2026-03-01T09:00', recurrence });
  const eventId = event.id;
  const occurrenceStart = '2026-03-08T16:00:00.000Z';
  assert.equal((await call('get_event', { eventId, occurrenceStart })).event.originalStart, occurrenceStart);
  assert.equal((await call('list_events')).events.length, 1);
  assert.equal(
    (await call('update_event', { eventId, etag: event.etag, currentTitle: 'Daily', currentStart: event.start, recurrence: null })).event.recurrence,
    undefined
  );
  assert.deepEqual((await call('list_events')).events, []);
});

test('the update tool removes a field from a series, not from one of its dates', async () => {
  const call = bind();
  const recurrence = { timing: { kind: 'daily', time: '09:00' }, timeZone: zone };
  const { event } = await call('create_event', { title: 'Daily', start: '2026-03-01T09:00', notes: 'Agenda', recurrence });
  const ref = { eventId: event.id, etag: event.etag, currentTitle: 'Daily', currentStart: event.start };
  const occurrenceStart = '2026-03-08T16:00:00.000Z';
  const one = { ...ref, currentStart: occurrenceStart, scope: 'occurrence', occurrenceStart, notes: null };
  assert.equal((await call('update_event', one)).error, 'INVALID_INPUT');
  const changed = (await call('update_event', { ...ref, timeZone: null, notes: null })).event;
  assert.deepEqual([changed.timeZone, changed.notes, changed.start], [undefined, undefined, event.start]);
});

test('native failures are withheld and no unbound tool can access another workspace', async () => {
  const store = {
    get() {
      throw new Error('SQLITE_ERROR /private/file token');
    },
  };
  const input = { eventId: '1' };
  assert.deepEqual(await bind({ store })('get_event', input), { error: 'CALENDAR_UNAVAILABLE' });
  assert.deepEqual(await modules.get('calendar_get_event').invoke({ input }), {
    error: 'CALENDAR_UNAVAILABLE',
  });
});

test('each projected calendar command preserves its validated example separately', async (t) => {
  const { lifecycle, workspaceId } = await installedCalendar(t);
  const definition = defineAgentPluginToolContribution({ filename: 'jini-agent-tools.json' });
  const { items, refusals } = await lifecycle.loadPluginContributions({ workspaceId, definition });
  const context = workspace();
  const loaded = items.map((item) => ({ ...item, module: item.module.withWorkspace(context) }));
  const contributions = createPluginContributionRegistry({});
  const projection = createAgentPluginToolProjection({
    registry: contributions,
    toolIdFor: pluginToolIdFor,
    issuedTokens: createIssuedTokenMemories(),
    capabilities: () => assert.fail('registration must not invoke tools'),
  });
  assert.deepEqual(projection.sync({ loaded, refusals }).refusals, []);
  const registrations = buildPluginContributionToolRegistrations({
    contributions,
    metadata: {},
    isEnabled: async () => true,
    resolveAuth: async () => null,
  });
  assert.deepEqual(
    registrations.map(({ descriptor }) => descriptor.id).sort(),
    declaration.tools.map(({ name }) => pluginToolIdFor({ pluginId: 'calendar', name })).sort()
  );
  const { compileCommandValidator } = createCommandValidation(
    (schema) => new Validator(schema, '2020-12', false)
  );
  for (const { name, inputSchema } of declaration.tools) {
    const id = pluginToolIdFor({ pluginId: 'calendar', name });
    const { descriptor } = registrations.find((tool) => tool.descriptor.id === id);
    const { examples, ...schema } = inputSchema;
    assert.deepEqual(descriptor.inputSchema, schema);
    assert.deepEqual(descriptor.inputExample, examples[0]);
    assert.deepEqual(compileCommandValidator(descriptor).validate(examples[0]), []);
  }
});

test('the page command tool validates input and uses only the bound workspace bridge', async () => {
  const input = { action: 'select_event', eventId: 'planning', originalStart: '2026-03-07' };
  const signal = new AbortController().signal;
  const calls = [];
  const module = modules.get('calendar_control_page');
  const { inputSchema: schema, effect } = declaration.tools.find(tool => tool.name === 'calendar_control_page');
  assert.equal(effect, 'write');
  const validator = new Validator(schema, '2020-12');
  const invoke = module.withWorkspace({
    ...workspace(),
    controlPage: async request => { calls.push(request); return true; },
  }).invoke;

  assert.deepEqual(await invoke({ input, signal }), { drawn: true });
  assert.deepEqual(calls, [{ command: input, signal }]);
  for (const invalid of [
    { action: 'select_event', eventId: '' },
    { action: 'select_host_item', hostId: 'task', eventId: 'planning' },
    { action: 'set_view', view: 'year' },
    { action: 'next', date: '2026-03-05' },
    { action: 'set_source_visible', sourceId: 'workspace', visible: 'true' },
    { action: 'constructor' },
  ]) {
    assert.equal(validator.validate(invalid).valid, false);
    assert.deepEqual(await invoke({ input: invalid, signal }), { error: 'INVALID_INPUT' });
  }
  assert.deepEqual(await invoke({ input: { action: 'go_to_date', date: '2026-02-30' } }), { error: 'INVALID_TIME' });
  assert.deepEqual(await invoke({ input, signal: AbortSignal.abort() }), { error: 'ABORTED' });
  assert.equal(calls.length, 1);
  assert.deepEqual(await bind()('control_page', input), { error: 'CALENDAR_PAGE_UNAVAILABLE' });
});

test('one occurrence can be edited, moved, cancelled and restored without changing its siblings', async () => {
  const context = workspace();
  const call = bind(context);
  const recurrence = { timing: { kind: 'daily', time: '09:00' }, timeZone: zone };
  const { event } = await call('create_event', { title: 'Daily', start: '2026-03-01T09:00', recurrence });
  const occurrenceStart = '2026-03-08T16:00:00.000Z';
  const ref = { eventId: event.id, occurrenceStart, etag: event.etag, scope: 'occurrence',
    currentTitle: 'Daily', currentStart: occurrenceStart };
  const edit = { ...ref, title: 'Only today', location: 'Hall', start: '2026-03-08T11:00' };
  for (const input of [edit, ref]) {
    const schema = declaration.tools.find(tool => tool.name === (input.title ? 'calendar_update_event' : 'calendar_delete_event')).inputSchema;
    assert.equal(new Validator(schema, '2020-12').validate(input).valid, true);
  }
  const moved = await call('update_event', edit);
  const [exception] = (await context.store.get({ id: event.id })).exceptions;
  assert.equal(exception.title, 'Only today');
  assert.equal(exception.location, 'Hall');
  assert.equal(Object.hasOwn(exception, 'timeZone'), false);
  assert.equal(Object.hasOwn(exception, 'notes'), false);
  assert.equal(moved.event.start, '2026-03-08T18:00:00.000Z');
  assert.equal(moved.event.end, '2026-03-08T19:00:00.000Z');
  assert.equal((await call('list_events')).events[0].title, 'Only today');
  assert.equal((await call('get_event', { eventId: event.id, occurrenceStart })).event.location, 'Hall');
  assert.equal((await call('get_event', { eventId: event.id, occurrenceStart: '2026-03-09T16:00Z' })).event.title, 'Daily');
  assert.equal((await call('delete_event', ref)).error, 'CHANGED');
  const current = { ...ref, etag: moved.event.etag, currentTitle: 'Only today', currentStart: moved.event.start };
  assert.equal((await call('delete_event', { ...current, scope: 'series' })).error, 'INVALID_INPUT');
  assert.deepEqual(await call('delete_event', current), { deleted: true });
  assert.deepEqual(await call('list_events'), { events: [] });
  const master = (await call('get_event', { eventId: event.id })).event;
  const restored = await context.store.removeException({ id: event.id, etag: master.etag, originalStart: occurrenceStart });
  assert.equal((await call('list_events')).events[0].start, occurrenceStart);
  assert.deepEqual(await call('delete_event', { eventId: event.id, scope: 'series', etag: restored.etag,
    currentTitle: 'Daily', currentStart: event.start }), { deleted: true, etag: '5', deletedAt: '2026-03-09T03:00:00.000Z' });
});

test('list collects bounded rows before doing one global sort and limit', async t => {
  const context = workspace();
  const call = bind(context);
  for (const hour of [12, 11, 10, 9]) {
    await call('create_event', { title: 'Window', start: '2026-03-08T' + String(hour).padStart(2, '0') + ':00' });
  }
  const sizes = [];
  const sort = Array.prototype.sort;
  t.after(() => { Array.prototype.sort = sort; });
  Array.prototype.sort = function (compare) {
    if (this[0]?.title === 'Window') sizes.push(this.length);
    return sort.call(this, compare);
  };
  const result = await call('list_events', { limit: 2 });
  assert.deepEqual(result.events.map(row => row.start), ['2026-03-08T16:00:00.000Z', '2026-03-08T17:00:00.000Z']);
  assert.deepEqual(sizes, [4]);
});

test('search includes a later occurrence with an edited title even at limit one', async () => {
  const call = bind();
  const recurrence = { timing: { kind: 'hourly', minute: 0 }, timeZone: zone };
  const { event } = await call('create_event', { title: 'Daily', start: '2026-03-08T09:00', recurrence });
  await call('update_event', { eventId: event.id, etag: event.etag, scope: 'occurrence',
    occurrenceStart: '2026-03-08T20:00Z', currentTitle: 'Daily', currentStart: '2026-03-08T20:00:00.000Z', title: 'Lunch' });
  const result = await call('list_events', { query: 'Lunch', limit: 1 });
  assert.deepEqual(result.events.map(row => row.title), ['Lunch']);
});

test('all-day tool writes preserve the zone for conversion to timed events', async () => {
  const context = workspace();
  const call = bind(context);
  const day = { title: 'Holiday', start: '2026-03-08', end: '2026-03-09', allDay: true };
  const captured = bind({ store: { create: ({ event }) => event }, timeZone: zone });
  const timeZone = 'Asia/Tokyo';
  assert.deepEqual((await captured('create_event', { ...day, timeZone })).event, { ...day, timeZone });
  assert.deepEqual((await captured('create_event', day)).event, { ...day, timeZone: zone });

  const { event } = await call('create_event', { ...day, timeZone });
  const timed = (await call('update_event', { eventId: event.id, etag: event.etag,
    currentTitle: event.title, currentStart: event.start, start: '2026-03-08T10:00', end: '2026-03-08T11:00' })).event;
  assert.deepEqual([timed.allDay, timed.timeZone, timed.start, timed.end],
    [false, timeZone, '2026-03-08T01:00:00.000Z', '2026-03-08T02:00:00.000Z']);
  const changed = (await call('update_event', { eventId: timed.id, etag: timed.etag,
    currentTitle: timed.title, currentStart: timed.start, ...day })).event;
  assert.deepEqual(await context.store.get({ id: event.id }), { ...changed, ...day, timeZone });
});

test('updates look up a zone only for unzoned wall times, including end-only edits', async () => {
  const reads = [];
  const workshop = { title: 'Workshop', start: '2026-03-08T09:00:00.000Z', etag: '42' };
  const store = {
    get({ id }) { reads.push(id); return { ...workshop, timeZone: 'Asia/Tokyo' }; },
    update({ event }) { return event; },
  };
  const call = bind({ store, timeZone: zone });
  const ref = { eventId: 'workshop', etag: '42', currentTitle: workshop.title, currentStart: workshop.start };
  const end = '2026-03-08T10:00';
  for (const patch of [{ end, timeZone: 'UTC' }, { end: end + 'Z' }, { title: 'Later' }]) {
    assert.deepEqual(await call('update_event', { ...ref, ...patch }), { event: patch });
  }
  for (const patch of [{ start: '2026-03-08' }, { allDay: true }]) {
    assert.deepEqual(await call('update_event', { ...ref, ...patch, timeZone: zone }), {
      event: { ...patch, timeZone: zone },
    });
  }
  // Each update reads the event once, to check it is the one named; the zone needs no second read.
  assert.deepEqual(reads, Array(5).fill(ref.eventId));
  assert.deepEqual(await call('update_event', { ...ref, end }), { event: { end, timeZone: 'Asia/Tokyo' } });
  assert.deepEqual(reads, Array(6).fill(ref.eventId));
});

for (const timeZone of ['America/Los_Angeles', 'Asia/Tokyo']) {
  test(`list orders all-day events at local day start before applying limit in ${timeZone}`, async () => {
    const call = bind({ ...workspace(), timeZone });
    const range = { start: '2026-03-08T00:00:00Z', end: '2026-03-10T00:00:00Z' };
    for (const [title, start] of [
      ['Morning', '2026-03-09T01:00'],
      ['All day', '2026-03-09'],
      ['Evening', '2026-03-08T22:00'],
    ]) {
      assert.equal((await call('create_event', { title, start })).event.title, title);
    }
    const titles = async (limit) => (await call('list_events', { range, limit })).events.map(row => row.title);
    assert.deepEqual(await titles(3), ['Evening', 'All day', 'Morning']);
    assert.deepEqual(await titles(1), ['Evening']);
    assert.deepEqual(await titles(2), ['Evening', 'All day']);
  });
}

test('reads and patches host-owned calendar visibility within the bound workspace', async () => {
  const sources = [
    { id: 'workspace', name: 'Workspace', visible: true },
    { id: 'jobs', name: 'Jobs', color: 'teal', visible: true },
  ];
  const sourcePreferences = {
    async get() { return structuredClone(sources); },
    async setVisible({ sourceId, visible }) {
      const source = sources.find(({ id }) => id === sourceId);
      if (!source) return undefined;
      source.visible = visible;
      return this.get();
    },
  };
  const context = { ...workspace(), sourcePreferences };
  assert.deepEqual(await bind(context)('get_source_visibility'), { sources });
  assert.deepEqual(await bind(context)('set_source_visibility', { sourceId: 'unknown', visible: false }),
    { error: 'NOT_FOUND' });
  assert.deepEqual(await bind(context)('set_source_visibility', { sourceId: 'workspace', visible: false }), {
    sources: [
      { id: 'workspace', name: 'Workspace', visible: false },
      { id: 'jobs', name: 'Jobs', color: 'teal', visible: true },
    ],
  });
  assert.equal((await bind(context)('get_source_visibility')).sources[0].visible, false);
  assert.deepEqual(await bind()('get_source_visibility'), { error: 'SOURCE_PREFERENCES_UNAVAILABLE' });
});

test('workspace availability clips and merges events, including moved, cancelled and all-day dates', async () => {
  const context = { ...workspace(), timeZone: '+02:00' };
  const call = bind(context);
  const { event } = await call('create_event', {
    title: 'Private details', start: '2026-03-07T10:00',
    recurrence: { timing: { kind: 'daily', time: '10:00' }, timeZone: '+02:00' },
  });
  const cancelled = await context.store.addException({ id: event.id, etag: event.etag,
    exception: { kind: 'cancelled', originalStart: '2026-03-08T08:00:00Z' } });
  await context.store.addException({ id: event.id, etag: cancelled.etag,
    exception: { kind: 'moved', originalStart: '2026-03-09T08:00:00Z',
      start: '2026-03-08T12:00:00Z', end: '2026-03-08T13:00:00Z' } });
  await call('create_event', { title: 'Overlap', start: '2026-03-07T08:45:00Z', end: '2026-03-07T10:00:00Z' });
  await call('create_event', { title: 'All day', start: '2026-03-09' });

  const stamp = value => value + ':00.000Z';
  const span = (start, end) => ({ start: stamp(start), end: stamp(end) });
  const range = span('2026-03-07T08:30', '2026-03-09T23:00');
  assert.deepEqual(await call('free_busy', { range }), {
    range: { ...range, timeZone: '+02:00' }, complete: true,
    busy: [
      span('2026-03-07T08:30', '2026-03-07T10:00'),
      span('2026-03-08T12:00', '2026-03-08T13:00'),
      span('2026-03-08T22:00', '2026-03-09T22:00'),
    ],
    free: [
      span('2026-03-07T10:00', '2026-03-08T12:00'),
      span('2026-03-08T13:00', '2026-03-08T22:00'),
      span('2026-03-09T22:00', '2026-03-09T23:00'),
    ],
  });
  assert.deepEqual(await call('find_time', { range, durationMinutes: 30, limit: 2 }), {
    range: { ...range, timeZone: '+02:00' }, complete: true,
    slots: [span('2026-03-07T10:00', '2026-03-07T10:30'), span('2026-03-07T10:30', '2026-03-07T11:00')],
  });
  assert.deepEqual(await call('find_time', { range, durationMinutes: 0 }), { error: 'INVALID_INPUT' });
});

test('does not suggest openings when the store skips a record or expansion is incomplete', async () => {
  const corrupt = bind({ timeZone: 'UTC', store: { async listByRange({ onSkipped }) {
    onSkipped({ id: 'unreadable' });
    return [];
  } } });
  const range = { start: '2026-03-07T00:00:00Z', end: '2026-03-08T00:00:00Z', timeZone: 'UTC' };
  const reply = await corrupt('find_time', { range, durationMinutes: 20 });
  assert.deepEqual(reply, {
    range: { ...range, start: '2026-03-07T00:00:00.000Z', end: '2026-03-08T00:00:00.000Z' },
    complete: false, slots: [],
  });

  const dense = bind({ ...workspace(), timeZone: 'UTC' });
  assert.ok((await dense('create_event', {
    title: 'Dense', start: range.start, end: '2026-03-07T00:01:00Z',
    recurrence: { timing: { kind: 'cron', expression: '* * * * *' }, timeZone: 'UTC' },
  })).event);
  const availability = await dense('free_busy', { range });
  assert.equal(availability.complete, false);
  assert.deepEqual(availability.free, []);
});

test('find-a-time honors cancellation when an empty store read completes', async () => {
  const controller = new AbortController();
  const store = { async listByRange({ signal }) {
    assert.equal(signal, controller.signal);
    controller.abort();
    return [];
  } };
  const tool = modules.get('calendar_find_time').withWorkspace({ store, timeZone: 'UTC' });
  const result = await tool.invoke({
    input: { range: { start: '2026-03-07T00:00:00Z', end: '2026-03-08T00:00:00Z' }, durationMinutes: 20 },
    signal: controller.signal,
  });
  assert.deepEqual(result, { error: 'ABORTED' });
});
