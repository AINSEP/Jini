import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import { mountCalendar } from '../ui/calendar.mjs';

const html = await readFile(new URL('../ui/calendar.html', import.meta.url), 'utf8');
const item = {
  id: 'event', title: '<button data-action="delete">Hello</button>',
  start: '2026-03-03T09:00:00Z', end: '2026-03-03T10:00:00Z', allDay: false, etag: '42',
};

async function mount(t, reply = () => ({ events: [item] }), timeZone = 'UTC', options = {}) {
  const { window } = new JSDOM(html);
  const root = window.document.querySelector('.jini-calendar');
  Object.assign(root.dataset, { today: '2026-03-03', view: 'week' });
  const calls = [];
  const app = mountCalendar({
    root,
    invoke(name, input) {
      calls.push({ name, input });
      return reply(name, input);
    },
  }, { timeZone, locale: 'en-GB', ...options });
  t.after(() => { app.destroy(); window.close(); });
  await app.ready;
  const find = (selector) => root.querySelector(selector);
  const action = (key) => find(`[data-action="${key}"]`);
  const fire = (target, type) => target.dispatchEvent(new window.Event(type, { bubbles: true, cancelable: true }));
  return { app, root, window, calls, find, action, fire };
}

test('delegated clicks and keyboard commands navigate once each, unknown actions are inert', async (t) => {
  const { app, calls, window, action } = await mount(t);
  assert.equal(calls.length, 1);
  action('prev').click();
  await setImmediate();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].input.range.start, '2026-02-23T00:00:00.000Z');
  action('next').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await setImmediate();
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[2], calls[0]);
  action('today').dataset.action = 'constructor';
  action('constructor').click();
  app.destroy();
  action('next').click();
  assert.equal(calls.length, 3);
});

test('Sunday week navigation and Today pass matching ranges to the list tool', async (t) => {
  const { action, calls, find } = await mount(t, () => ({ events: [] }), 'UTC', { weekStart: 0 });
  assert.equal(find('.jini-calendar__dow-long').textContent, 'Sun');
  const current = {
    name: 'calendar_list_events',
    input: { range: {
      start: '2026-03-01T00:00:00.000Z', end: '2026-03-08T00:00:00.000Z', timeZone: 'UTC',
    }, limit: 200 },
  };
  assert.deepEqual(calls[0], current);
  action('next').click();
  await setImmediate();
  assert.deepEqual(calls[1].input.range, {
    start: '2026-03-08T00:00:00.000Z', end: '2026-03-15T00:00:00.000Z', timeZone: 'UTC',
  });
  action('today').click();
  await setImmediate();
  assert.deepEqual(calls[2], current);
});

test('a full page in every subrange stays within the request budget', async (t) => {
  const events = Array.from({ length: 200 }, (_, index) => ({ ...item, id: `full${index}` }));
  const { calls, find } = await mount(t, () => ({ events }));
  await setImmediate();
  assert.ok(calls.length <= 32, `made ${calls.length} requests`);
  assert.match(find('[role="status"]').textContent, /Too many events/);
});

test('a range past one page of events is read in halves, and a save says so', async (t) => {
  const events = Array.from({ length: 201 }, (_, index) => ({
    ...item, id: `e${index}`, start: new Date(Date.parse(item.start) + index * 60000).toISOString(),
    end: new Date(Date.parse(item.start) + (index + 1) * 60000).toISOString(),
  }));
  const list = ({ range }) => ({ events: events.filter((event) =>
    event.start < range.end && event.end > range.start).slice(0, 200) });
  const { find, action, root } = await mount(t, (name, input) => name === 'calendar_list_events' ? list(input) : {});
  await setImmediate();
  assert.equal(root.querySelectorAll('[data-action="select"]').length, 201);
  assert.equal(find('[role="status"]').textContent, '');
  action('select').click();
  action('delete').click();
  action('confirm-delete').click();
  await setImmediate();
  assert.equal(find('[role="status"]').textContent, 'Event deleted.');
});

test('a movable host item is moved by the host and shows its details', async (t) => {
  const moved = [];
  const opened = [];
  let start = '2026-03-03T11:00:00.000Z';
  const { find, action, calls, fire, window } = await mount(t, undefined, 'UTC', {
    hostEvents: () => [{ id: 'job', title: 'Job', start, movable: true, note: 'Runs every hour', actionLabel: 'Change' }],
    openHostEvent: (id) => opened.push(id),
    async moveHostEvent(id, change) {
      moved.push([id, change]);
      start = change.start;
    },
  });
  fire(find('[data-host]'), 'dragstart');
  fire(find('[data-day="2026-03-04"]'), 'drop');
  await setImmediate();
  assert.deepEqual(moved, [['job', { start: '2026-03-04T11:00:00.000Z' }]]);
  assert.equal(find('[data-host]').closest('[data-day]').dataset.day, '2026-03-04');
  find('[data-host]').click();
  assert.equal(find('.jini-calendar__note').textContent, 'Runs every hour');
  assert.equal(action('host-open').textContent, 'Change');
  assert.equal(window.document.activeElement, find('aside'));
  action('host-open').click();
  assert.deepEqual(opened, ['job']);
  assert.deepEqual(calls.map((call) => call.name), ['calendar_list_events', 'calendar_list_events']);
});

test('a host can drive the page, follow it and mark its controls', async (t) => {
  const changes = [];
  const { app, find, window } = await mount(t, undefined, 'UTC', {
    view: 'day',
    selection: { eventId: 'event' },
    onChange: (state) => changes.push(state),
    attributes: ({ control, selected }) => ({ 'data-agent-element': selected ? 'selected' : control }),
  });
  assert.equal(find('aside h3').textContent, item.title);
  assert.equal(find('[aria-pressed="true"]').getAttribute('data-agent-element'), 'selected');
  assert.equal(find('select').getAttribute('data-agent-element'), 'view');
  assert.equal(await app.goTo('2026-03-10'), true);
  assert.equal(await app.setView('week'), true);
  assert.equal(await app.goTo('soon'), false);
  assert.equal(await app.select({ eventId: 'missing' }), false);
  find('[data-action="new"]').click();
  const form = find('form');
  assert.equal(await app.previous(), true);
  assert.equal(find('form'), form);
  assert.equal(await app.select(), false);
  form.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await setImmediate();
  assert.deepEqual(changes.map(({ view, date, selection }) => [view, date, selection?.eventId]), [
    ['day', '2026-03-03', undefined],
    ['day', '2026-03-03', 'event'],
    ['day', '2026-03-10', undefined],
    ['week', '2026-03-10', undefined],
    ['week', '2026-03-03', undefined],
  ]);
  assert.equal(app.state().range.start, '2026-03-02T00:00:00.000Z');
});

test('assistant page commands settle after the requested drawing through the host bridge', async t => {
  const { default: tool } = await import('../tools/control-page.mjs');
  const events = [
    item,
    { ...item, id: 'task', title: 'Event from a source', sourceId: 'external', sourceLabel: 'External', readOnly: true },
  ];
  let delayEvents = false;
  let resolveEvents;
  const { app, action, find } = await mount(t, () => delayEvents
    ? new Promise(resolve => { resolveEvents = resolve; }) : { events }, 'UTC', {
    sources: [],
    hostEvents: () => [{ id: 'task', title: 'Host task', start: item.start, details: 'From the host' }],
  });
  const port = { store: {}, controlPage: app.executePageCommand };
  const call = input => tool.withWorkspace(port).invoke({ input });
  const command = async (action, args) => assert.deepEqual(await call({ action, ...args }), { drawn: true });

  delayEvents = true;
  let drawn = false;
  const change = call({ action: 'set_view', view: 'day' }).then(result => { drawn = true; return result; });
  await setImmediate();
  assert.equal(drawn, false);
  resolveEvents({ events });
  delayEvents = false;
  assert.deepEqual(await change, { drawn: true });
  assert.equal(app.state().view, 'day');
  assert.equal(app.state().range.start, '2026-03-03T00:00:00.000Z');

  await command('go_to_date', { date: '2026-03-04' });
  assert.ok(find('[data-day="2026-03-04"]'));
  await command('next');
  assert.ok(find('[data-day="2026-03-05"]'));
  await command('previous');
  assert.ok(find('[data-day="2026-03-04"]'));
  await command('today');
  assert.ok(find('[data-day="2026-03-03"]'));
  await command('select_event', { eventId: item.id });
  assert.equal(find('aside h3').textContent, item.title);
  await command('select_host_item', { hostId: 'task' });
  assert.equal(find('aside h3').textContent, 'Host task');
  await command('select_host_item', { hostId: 'task', sourceId: 'external' });
  assert.equal(find('aside h3').textContent, 'Event from a source');
  await command('set_source_visible', { sourceId: 'workspace', visible: false });
  assert.equal(action('select'), null);
  await command('set_source_visible', { sourceId: 'workspace', visible: true });
  assert.ok(action('select'));

  assert.deepEqual(await call({ action: 'select_host_item', hostId: 'absent' }), { error: 'PAGE_COMMAND_NOT_DRAWN' });
  app.destroy();
  assert.deepEqual(await call({ action: 'today' }), { error: 'PAGE_COMMAND_NOT_DRAWN' });
});

test('allows a workspace-only calendar to show and hide its own events', async t => {
  const { app, root } = await mount(t, undefined, 'UTC', { sources: [] });
  const toggle = root.querySelector('button[data-source="workspace"]');
  assert.equal(toggle?.getAttribute('aria-pressed'), 'true');
  assert.equal(root.querySelectorAll('.jini-calendar__event').length, 1);
  assert.equal(await app.setSourceVisible('workspace', false), true);
  assert.equal(root.querySelectorAll('.jini-calendar__event').length, 0);
  assert.equal(root.querySelector('button[data-source="workspace"]')?.getAttribute('aria-pressed'), 'false');
});

test('sources are coloured, hidden on request and reported for saving', async (t) => {
  const changes = [];
  const { app, find, root } = await mount(t, undefined, 'UTC', {
    sources: [{ id: 'jobs', name: 'Jobs', color: 'teal' }],
    hiddenSources: ['workspace'],
    hostEvents: () => [{ id: 'job', title: 'Job', start: '2026-03-03T11:00:00Z', source: 'jobs' }],
    onChange: (state) => changes.push(state.hiddenSources),
  });
  const shown = () => [...root.querySelectorAll('.jini-calendar__event')].map((card) => card.dataset.source);
  assert.deepEqual(shown(), ['jobs']);
  assert.equal(find('[data-host]').style.getPropertyValue('--jini-calendar-source'), 'teal');
  find('[data-action="source"][data-source="workspace"]').click();
  assert.deepEqual(shown().sort(), ['jobs', 'workspace']);
  assert.equal(await app.setSourceVisible('jobs', false), true);
  assert.equal(await app.setSourceVisible('other', false), false);
  assert.deepEqual(shown(), ['workspace']);
  await setImmediate();
  assert.deepEqual(changes, [['workspace'], [], ['jobs']]);
});

test('kind visibility filters host and workspace items independently of their source', async (t) => {
  const changes = [];
  const meeting = { ...item, id: 'meeting', title: 'Meeting' };
  const focus = { ...item, id: 'focus', title: 'Focus', start: '2026-03-03T11:00:00Z', end: '2026-03-03T12:00:00Z' };
  const { app, root } = await mount(t, () => ({ events: [meeting, focus] }), 'UTC', {
    sources: [{ id: 'meetings', name: 'Imported' }],
    kinds: [
      { id: 'meetings', name: 'Meetings', color: 'teal' },
      { id: 'focus', name: 'Focus time', color: 'purple' },
    ],
    hiddenKinds: ['meetings'],
    classifyWorkspaceEvent: ({ id }) => id === 'meeting' ? 'meetings' : 'focus',
    hostEvents: () => [
      { id: 'host-meeting', title: 'Host meeting', start: '2026-03-03T13:00:00Z', source: 'meetings', kindId: 'meetings' },
      { id: 'host-focus', title: 'Host focus', start: '2026-03-03T14:00:00Z', source: 'meetings' },
    ],
    onChange: (state) => changes.push(state.hiddenKinds),
  });
  const shown = () => [...root.querySelectorAll('.jini-calendar__event')].map((card) => card.title);
  assert.deepEqual(shown(), ['Focus, 11:00', 'Host focus, 14:00']);
  assert.equal(await app.select({ eventId: 'meeting' }), false);
  assert.equal(await app.select({ hostId: 'host-meeting' }), false);
  assert.equal(await app.setKindVisible('meetings', true), true);
  assert.deepEqual(shown(), ['Meeting, 09:00', 'Focus, 11:00', 'Host meeting, 13:00', 'Host focus, 14:00']);
  assert.equal(await app.select({ eventId: 'focus' }), true);
  assert.equal(await app.setKindVisible('meetings', false), true);
  assert.deepEqual(app.state().selection, { eventId: 'focus' });
  assert.equal(await app.setSourceVisible('meetings', false), true);
  assert.deepEqual(shown(), ['Focus, 11:00']);
  assert.equal(await app.setKindVisible('meetings', true), true);
  assert.deepEqual(shown(), ['Meeting, 09:00', 'Focus, 11:00']);
  assert.equal(await app.select({ eventId: 'meeting' }), true);
  assert.equal(await app.setKindVisible('meetings', false), true);
  assert.equal(app.state().selection, undefined);
  assert.equal(await app.setKindVisible('unknown', false), false);
  assert.deepEqual(app.state().hiddenKinds, ['meetings']);
  assert.deepEqual(changes.at(-1), ['meetings']);
  assert.equal(await app.setKindVisible('focus', false), true);
  assert.deepEqual(shown(), []);
  assert.deepEqual(changes.at(-1), ['meetings', 'focus']);
  const savedChangeCount = changes.length;
  assert.equal(await app.setKindVisible('meetings', false), true);
  assert.deepEqual(app.state().hiddenKinds, ['meetings', 'focus']);
  assert.equal(changes.length, savedChangeCount);
});

test('drag cancellation leaves position unchanged and a drop updates by etag', async (t) => {
  const { action, find, calls, fire } = await mount(t);
  const entry = action('select');
  const destination = find('[data-day="2026-03-04"]');
  fire(entry, 'dragstart');
  fire(entry, 'dragend');
  fire(destination, 'drop');
  assert.equal(calls.length, 1);
  assert.equal(entry.closest('[data-day]').dataset.day, '2026-03-03');
  fire(entry, 'dragstart');
  fire(destination, 'drop');
  assert.deepEqual(calls[1], {
    name: 'calendar_update_event',
    input: { eventId: 'event', etag: '42', currentTitle: item.title, currentStart: item.start, start: '2026-03-04T09:00:00', timeZone: 'UTC' },
  });
});

test('invalid resize is refused and valid resize updates the end only', async (t) => {
  const { find, calls, fire } = await mount(t);
  fire(find('[data-resize]'), 'dragstart');
  fire(find('[data-day="2026-03-02"]'), 'drop');
  assert.equal(calls.length, 1);
  assert.equal(find('[role="status"]').textContent, 'Choose an end after the start.');
  fire(find('[data-resize]'), 'dragstart');
  fire(find('[data-day="2026-03-04"]'), 'drop');
  assert.deepEqual(calls[1].input, { eventId: 'event', etag: '42', currentTitle: item.title, currentStart: item.start, end: '2026-03-04T10:00:00', timeZone: 'UTC' });
});

// jsdom has no layout or hover and takes drag events wherever they are sent, so it cannot show a
// drag slipping from a handle to its card. That needs real mouse drags in a browser; these tests
// cover what the handle and the drag draw and do.
test('a click on the resize handle opens the event, as a click on the card does', async (t) => {
  const { find, calls } = await mount(t);
  find('[data-resize]').click();
  assert.equal(find('aside h3').textContent, item.title);
  assert.equal(find('[data-action="select"]').getAttribute('aria-pressed'), 'true');
  assert.equal(calls.length, 1);
});

test('opening an event focuses its panel, so that pressing Enter again changes nothing', async (t) => {
  const { find, window, calls } = await mount(t);
  const enter = (target) => target.dispatchEvent(
    new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  enter(find('[data-action="select"]'));
  const panel = window.document.activeElement;
  assert.equal(panel, find('aside.jini-calendar__panel'));
  assert.equal(panel.getAttribute('aria-label'), item.title);
  assert.equal(panel.tabIndex, -1);
  enter(panel);
  await setImmediate();
  assert.equal(calls.length, 1);
  assert.equal(window.document.activeElement, panel);
});

// Saves wait until the test lets them through, as a slow store does.
async function slowStore(t) {
  let saved = item;
  const waiting = [];
  const mounted = await mount(t, (name, input) => {
    if (name !== 'calendar_update_event') return { events: [saved] };
    return new Promise((resolve) => waiting.push((refusal) => {
      if (refusal) return resolve({ error: refusal });
      saved = { ...item, end: `${input.end}Z`, etag: `${saved.etag}+` };
      resolve({ event: saved });
    }));
  });
  const updates = () => mounted.calls.filter((call) => call.name === 'calendar_update_event')
    .map((call) => [call.input.end, call.input.etag]);
  mounted.action('select').click();
  return { ...mounted, updates, answer: async (refusal) => { waiting.shift()(refusal); await setImmediate(); } };
}

test('a second press on an end button waits for the first save, then steps from it', async (t) => {
  const { root, action, updates, answer } = await slowStore(t);
  action('end-later').click();
  // Inert would drop the second press in a browser, and jsdom would not show it.
  assert.notEqual(root.inert, true);
  action('end-later').click();
  assert.deepEqual(updates(), [['2026-03-03T10:30:00', '42']]);
  await answer();
  assert.deepEqual(updates(), [['2026-03-03T10:30:00', '42'], ['2026-03-03T11:00:00', '42+']]);
  await answer();
  assert.equal(updates().length, 2);
  assert.ok(action('end-later'));
});

const pointer = (window, target, type) => target.dispatchEvent(
  new window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }));
// A drawing held back by a press is made just after the release.
const released = () => new Promise((resolve) => setTimeout(resolve, 5));

test('host requests settle when a held panel allows the requested drawing', { timeout: 10_000 }, async (t) => {
  const { app, action, find, window } = await mount(t, undefined, 'UTC', {
    sources: [{ id: 'external', name: 'External' }],
  });
  action('new').click();
  const cancel = find('form [data-action="cancel"]');
  pointer(window, cancel, 'pointerdown');

  const completed = [];
  const hidden = app.setSourceVisible('workspace', false).then(result => completed.push(['source', result]));
  const next = app.next().then(result => completed.push(['next', result]));
  await setImmediate();
  assert.deepEqual(completed, []);
  assert.ok(action('select'));

  pointer(window, cancel, 'pointerup');
  await Promise.all([hidden, next]);
  assert.deepEqual(completed, [['source', true], ['next', true]]);
  assert.ok(find('[data-day="2026-03-10"]'));
  assert.equal(find('[data-action="source"][data-source="workspace"]').getAttribute('aria-pressed'), 'false');
  assert.equal(find('form [data-action="cancel"]'), cancel);

  pointer(window, cancel, 'pointerdown');
  const overtaken = app.setSourceVisible('workspace', true);
  const final = app.setSourceVisible('workspace', false);
  pointer(window, cancel, 'pointerup');
  assert.deepEqual(await Promise.all([overtaken, final]), [false, true]);

  pointer(window, cancel, 'pointerdown');
  const abandoned = app.setSourceVisible('workspace', true);
  app.destroy();
  assert.equal(await abandoned, false);
});

test('a press held while a save is drawn keeps its button, and clicks when released', async (t) => {
  const { action, find, window, updates, answer } = await slowStore(t);
  action('end-later').click();
  const button = action('end-later');
  pointer(window, button, 'pointerdown');
  button.focus();
  await answer();
  assert.equal(action('end-later'), button);
  pointer(window, button, 'pointerup');
  button.click();
  await released();
  assert.notEqual(action('end-later'), button);
  assert.equal(window.document.activeElement, action('end-later'));
  assert.equal(find('[role="status"]').textContent, 'Event saved.');
  assert.deepEqual(updates(), [['2026-03-03T10:30:00', '42'], ['2026-03-03T11:00:00', '42+']]);
  await answer();
});

test('another button of the panel held while a save is drawn still clicks', async (t) => {
  const { action, find, window, answer } = await slowStore(t);
  action('end-later').click();
  const close = action('cancel');
  pointer(window, close, 'pointerdown');
  await answer();
  pointer(window, close, 'pointerup');
  close.click();
  await released();
  assert.equal(find('.jini-calendar__panel'), null);
});

const key = (window, target, type) => target.dispatchEvent(
  new window.KeyboardEvent(type, { key: ' ', bubbles: true, cancelable: true }));
const releases = [
  ['the pointer comes up outside the window', 'pointerdown', (window) => pointer(window, window, 'pointerup')],
  ['the pointer is cancelled', 'pointerdown', (window) => pointer(window, window.document.body, 'pointercancel')],
  ['the window is left', 'pointerdown', (window) => window.dispatchEvent(new window.Event('blur'))],
  ['Space comes up', 'keydown', (window) => key(window, window.document.body, 'keyup')],
];

for (const [name, down, release] of releases) {
  test(`a held drawing is made when ${name}`, async (t) => {
    const { action, window, answer } = await slowStore(t);
    action('end-later').click();
    const button = action('end-later');
    if (down === 'keydown') key(window, button, down);
    else pointer(window, button, down);
    await answer();
    assert.equal(action('end-later'), button);
    release(window);
    await released();
    assert.notEqual(action('end-later'), button);
  });
}

test('a held drawing is dropped when the calendar is removed', async (t) => {
  const { app, root, action, window, answer } = await slowStore(t);
  action('end-later').click();
  const button = action('end-later');
  pointer(window, button, 'pointerdown');
  await answer();
  pointer(window, button, 'pointerup');
  app.destroy();
  const drawn = root.innerHTML;
  await released();
  assert.equal(root.innerHTML, drawn);
});

test('a refused end step drops the presses waiting behind it and says why', async (t) => {
  const { find, action, updates, answer } = await slowStore(t);
  action('end-later').click();
  action('end-later').click();
  await answer('CONFLICT');
  assert.equal(updates().length, 1);
  assert.notEqual(find('[role="status"]').textContent, '');
  action('end-later').click();
  assert.equal(updates().length, 2);
  await answer();
});

test('presses still waiting when the calendar is removed are saved, and nothing is drawn', async (t) => {
  const { app, action, root, updates, answer } = await slowStore(t);
  action('end-later').click();
  action('end-later').click();
  app.destroy();
  const drawn = root.innerHTML;
  await answer();
  assert.deepEqual(updates(), [['2026-03-03T10:30:00', '42'], ['2026-03-03T11:00:00', '42+']]);
  await answer();
  assert.equal(root.innerHTML, drawn);
});

test('a waiting press the event cannot take is reported, though the host emptied the removed calendar', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const { app, action, root, updates, answer } = await slowStore(t);
  action('end-earlier').click();
  action('end-earlier').click();
  app.destroy();
  root.innerHTML = '';
  await answer();
  assert.equal(updates().length, 1);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments[0], /1 press\(es\).*not possible/);
});

test('presses that cannot be saved after the calendar is removed are reported', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const { app, action, updates, answer } = await slowStore(t);
  action('end-later').click();
  action('end-later').click();
  app.destroy();
  await answer('CONFLICT');
  assert.equal(updates().length, 1);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments[0], /2 press\(es\).*CONFLICT/);
});

test('the focus stays in the panel after a refused save or delete, so Escape still closes it', async (t) => {
  let answer;
  const { find, action, window } = await mount(t, (name) => name === 'calendar_list_events'
    ? { events: [item] } : new Promise((resolve) => { answer = resolve; }));
  const { document } = window;
  const refuse = async () => {
    // A browser does this when the page is made inert; jsdom does not.
    document.activeElement.blur();
    answer({ error: 'CONFLICT' });
    await setImmediate();
  };
  action('select').click();
  action('edit').click();
  const title = find('form input');
  title.focus();
  find('form').requestSubmit();
  await refuse();
  assert.equal(document.activeElement, title);
  action('cancel').click();
  action('select').click();
  action('delete').click();
  action('confirm-delete').focus();
  action('confirm-delete').click();
  await refuse();
  assert.equal(document.activeElement, action('confirm-delete'));
  document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(find('.jini-calendar__panel'), null);
});

test('editing a whole series moves the focus into the form, and back to the choice if it is refused', async (t) => {
  const repeated = { ...item, originalStart: item.start };
  let answer;
  const { find, action, window } = await mount(t, (name) => name === 'calendar_list_events'
    ? { events: [repeated] } : new Promise((resolve) => { answer = resolve; }));
  const { document } = window;
  const open = async (reply) => {
    action('series').focus();
    action('series').click();
    document.activeElement.blur();
    answer(reply);
    await setImmediate();
  };
  action('select').click();
  action('edit').click();
  await open({ error: 'NOT_FOUND' });
  assert.equal(document.activeElement, action('series'));
  await open({ event: { ...item, recurrence: { frequency: 'daily' } } });
  assert.equal(document.activeElement, find('form input'));
});

test('closing a panel opened from a date leaves the hours where they are', async (t) => {
  const { find, window } = await mount(t);
  withHourHeights(window);
  withFocusScrolling(window);
  const focused = [];
  const { focus } = window.HTMLElement.prototype;
  window.HTMLElement.prototype.focus = function (options) {
    focused.push([this.dataset.action, options?.preventScroll]);
    focus.call(this, options);
  };
  const grid = () => find('.jini-calendar__grid');
  find('[data-day="2026-03-04"] button[data-action="new"]').click();
  grid().scrollTop = 300;
  find('[data-action="cancel"]').click();
  // Nothing is prevented, so a page too low to show the date scrolls to it.
  assert.deepEqual(focused.at(-1), ['new', undefined]);
  assert.equal(grid().scrollTop, 300);
});

// A browser scrolls the grid to where a focused control sits unless it is told not to; jsdom never does.
function withFocusScrolling(window) {
  const { focus } = window.HTMLElement.prototype;
  window.HTMLElement.prototype.focus = function (options) {
    const grid = !options?.preventScroll && this.closest('.jini-calendar__grid');
    if (grid) grid.scrollTop = 0;
    focus.call(this, options);
  };
}

test('moving a card of the all-day row from the keyboard leaves the hours where they are', async (t) => {
  let event = { ...item, start: '2026-03-03', end: '2026-03-04', allDay: true };
  const { action, find, window } = await mount(t, (name, input) => {
    if (name !== 'calendar_update_event') return { events: [event] };
    event = { ...event, start: input.start, end: '2026-03-05' };
    return { event };
  });
  withHourHeights(window);
  withFocusScrolling(window);
  const grid = () => find('.jini-calendar__grid');
  grid().scrollTop = 300;
  action('select').dispatchEvent(new window.KeyboardEvent('keydown',
    { key: 'ArrowRight', altKey: true, bubbles: true, cancelable: true }));
  await setImmediate();
  assert.equal(window.document.activeElement, find('[data-day="2026-03-04"] [data-action="select"]'));
  assert.equal(grid().scrollTop, 300);
});

const moveRight = (window, target) => target.dispatchEvent(new window.KeyboardEvent('keydown',
  { key: 'ArrowRight', altKey: true, bubbles: true, cancelable: true }));
const dateOfDay = '[data-day="2026-03-03"] > button[data-action="new"]';

test('a card moved off the day on show leaves the focus on the date and says where it went', async (t) => {
  let event = item;
  const { action, find, window } = await mount(t, (name, input) => {
    if (name !== 'calendar_update_event') return { events: event.start < '2026-03-04' ? [event] : [] };
    event = { ...event, start: `${input.start}Z`, end: '2026-03-04T10:00:00Z' };
    return { event };
  }, 'UTC', { view: 'day' });
  moveRight(window, action('select'));
  await setImmediate();
  assert.equal(action('select'), null);
  assert.equal(window.document.activeElement, find(dateOfDay));
  assert.match(find('[role="status"]').textContent, /^Event moved to Wednesday,? 4 March 2026\.$/);
});

test('a host item moved off the day on show does not hand its focus to another item', async (t) => {
  let start = '2026-03-03T11:00:00.000Z';
  const other = { id: 'other', title: 'Other', start: '2026-03-03T13:00:00.000Z', movable: true };
  const { find, window } = await mount(t, () => ({ events: [] }), 'UTC', {
    view: 'day',
    hostEvents: () => [{ id: 'job', title: 'Job', start, movable: true }, other]
      .filter((entry) => entry.start.startsWith('2026-03-03')),
    async moveHostEvent(_, change) { start = change.start; },
  });
  moveRight(window, find('[data-host="0"]'));
  await setImmediate();
  assert.equal(window.document.activeElement, find(dateOfDay));
  assert.match(find('[role="status"]').textContent, /^Event moved to Wednesday,? 4 March 2026\.$/);
});

test('a held key stays one press on an end button while its save waits', async (t) => {
  const { action, window, updates, answer } = await slowStore(t);
  action('end-later').click();
  const repeat = new window.KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true });
  // False: the browser is told not to click again.
  assert.equal(action('end-later').dispatchEvent(repeat), false);
  await answer();
  assert.equal(updates().length, 1);
});

// jsdom has no layout; this gives the hour cells the height that makes the columns a time scale.
function withHourHeights(window, height = 48) {
  window.Element.prototype.getBoundingClientRect = function () {
    return { top: 0, height: this.hasAttribute('data-hour') ? height : 0 };
  };
}

test('the new end is drawn with its times while resizing, and cleared however the drag ends', async (t) => {
  const { find, root, window } = await mount(t);
  withHourHeights(window);
  // A drag at one height in the columns, so the end moves by whole days.
  const fire = (target, type) => target.dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true, clientY: 480 }));
  const boxes = () => [...root.querySelectorAll('.jini-calendar__draft')];
  const column = (day) => find(`[data-day="${day}"] .jini-calendar__timed`);
  const over = (day) => fire(column(day), 'dragover');
  const endings = [
    () => fire(find('[data-resize]'), 'dragend'),
    () => find('[data-resize]').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    () => fire(column('2026-03-04'), 'drop'),
  ];
  for (const end of endings) {
    fire(find('[data-resize]'), 'dragstart');
    over('2026-03-02');
    assert.equal(boxes().length, 0);
    over('2026-03-04');
    const drawn = boxes();
    assert.deepEqual(drawn.map((box) => [box.closest('[data-day]').dataset.day, box.textContent]),
      [['2026-03-03', '09:00 \u2013 10:00'], ['2026-03-04', '09:00 \u2013 10:00']]);
    over('2026-03-04');
    assert.equal(boxes()[0], drawn[0]);
    end();
    assert.equal(boxes().length, 0);
  }
});

test('the resize handle is only faded out, never removed, when the pointer is elsewhere', async () => {
  const sheet = await readFile(new URL('../ui/calendar.css', import.meta.url), 'utf8');
  // Narrow month and week columns offer no handle at any time, so there is nothing to slip off.
  const css = sheet.replace(/@container \(24rem < width <= 40rem\) \{[\s\S]*?\n\}\n/, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const handle = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, selectors]) =>
    selectors.split(',').some((selector) => /\.jini-calendar__resize(\[[^\]]*\])?$/.test(selector.trim())));
  assert.ok(handle.some(([, , body]) => /opacity: 0;/.test(body) && /display: grid;/.test(body)));
  for (const [, selectors, body] of handle) {
    assert.doesNotMatch(body, /display: none|visibility|pointer-events/, selectors.trim());
  }
});

test('only a whole-day end is labelled as the day after the last one', async (t) => {
  const { find, action } = await mount(t);
  action('new').click();
  const label = () => find('form [data-end-label]').textContent;
  assert.equal(label(), 'End');
  find('form').elements.allDay.click();
  assert.equal(label(), 'End (exclusive)');
});

test('the editor defaults to one hour, rejects bad spans, and saves exclusive all-day ends', async (t) => {
  const { find, calls, fire } = await mount(t);
  find('[data-date="2026-03-04"]').click();
  const form = find('form');
  const { title, start, end, allDay } = form.elements;
  title.value = ' Planning ';
  assert.deepEqual([allDay.checked, start.value, end.value], [true, '2026-03-04', '2026-03-05']);
  allDay.click();
  assert.equal(start.value, '2026-03-04T09:00');
  assert.equal(end.value, '2026-03-04T10:00');
  for (const value of [start.value, '2026-03-03T10:00']) {
    end.value = value;
    fire(form, 'submit');
    assert.equal(calls.length, 1);
  }
  allDay.click();
  assert.equal(start.value, '2026-03-04');
  assert.equal(end.value, '2026-03-05');
  fire(form, 'submit');
  assert.deepEqual(calls[1], {
    name: 'calendar_create_event',
    input: { title: 'Planning', start: '2026-03-04', end: '2026-03-05', allDay: true, timeZone: 'UTC', location: '', notes: '' },
  });
});

test('switching all day on and off again brings the typed times back', async (t) => {
  const { find, action } = await mount(t);
  action('new').click();
  const { start, end, allDay } = find('form').elements;
  for (const times of [
    ['2026-03-03T14:30', '2026-03-03T15:15'],
    ['2026-03-03T22:00', '2026-03-04T02:00'],
    ['2026-03-03T22:00', '2026-03-04T00:00'],
  ]) {
    [start.value, end.value] = times;
    allDay.click();
    allDay.click();
    assert.deepEqual([start.value, end.value], times);
  }
});

test('server text is inert and a stale edit leaves the draft intact', async (t) => {
  const { action, calls, find, fire } = await mount(t, (name) =>
    name === 'calendar_list_events' ? { events: [item] } : { error: 'CHANGED' });
  assert.equal(action('delete'), null);
  action('select').click();
  assert.equal(find('aside h3').textContent, item.title);
  action('edit').click();
  const form = find('form');
  form.elements.title.value = 'Changed title';
  fire(form, 'submit');
  await setImmediate();
  assert.deepEqual(calls[1].input, {
    title: 'Changed title', eventId: 'event', etag: '42', currentTitle: item.title, currentStart: item.start, allDay: false, notes: '', location: '',
  });
  assert.match(find('[role="status"]').textContent, /event changed/i);
  assert.equal(find('form').elements.title.value, 'Changed title');
});

test('a reload keeps the open form, its text and focus, and saves against the revision it opened', async (t) => {
  let etag = '42';
  const { app, action, calls, find, fire, window } = await mount(t, (name) =>
    name === 'calendar_list_events' ? { events: [{ ...item, etag }] } : { error: 'CHANGED' });
  action('new').click();
  const added = find('form');
  added.elements.title.value = 'Half typed';
  added.elements.title.focus();
  await app.refresh();
  assert.equal(find('form'), added);
  assert.equal(window.document.activeElement, added.elements.title);
  action('cancel').click();
  action('select').click();
  action('edit').click();
  const form = find('form');
  form.elements.title.value = 'Renamed';
  etag = '43';
  const reload = app.refresh();
  assert.equal(find('form'), form);
  await reload;
  fire(form, 'submit');
  await setImmediate();
  assert.equal(calls.at(-1).input.etag, '42');
  assert.equal(find('form'), form);
  assert.match(find('[role="status"]').textContent, /event changed/i);
});

test('opening another form starts clean instead of keeping the one that was open', async (t) => {
  const { action, calls, find, fire } = await mount(t);
  action('select').click();
  action('edit').click();
  action('new').click();
  const added = find('form');
  assert.equal(added.querySelector('h3').textContent, 'New event');
  assert.equal(added.elements.title.value, '');
  added.elements.title.value = 'Second';
  fire(added, 'submit');
  assert.equal(calls[1].name, 'calendar_create_event');
  assert.equal(calls[1].input.title, 'Second');
  assert.equal('eventId' in calls[1].input, false);
  await setImmediate();
  find('[data-date="2026-03-04"]').click();
  find('[data-date="2026-03-06"]').click();
  assert.equal(find('form').elements.start.value, '2026-03-06');
});

test('moving or retiming an event leaves its own time zone in place', async (t) => {
  const { createCalendarStore } = await import('../lib/store.mjs');
  const update = await import('../tools/update-event.mjs');
  const store = createCalendarStore();
  const event = await store.create({ event: {
    title: 'Call', start: '2026-03-03T17:00:00.000Z', end: '2026-03-03T18:00:00.000Z', timeZone: 'Europe/Madrid',
  } });
  const tool = update.default.withWorkspace({ store, timeZone: 'America/Los_Angeles' });
  const { action, find, fire } = await mount(t, async (name, input) => name === 'calendar_list_events'
    ? { events: [await store.get({ id: event.id })] } : tool.invoke({ input }), 'America/Los_Angeles');
  fire(action('select'), 'dragstart');
  fire(find('[data-day="2026-03-04"]'), 'drop');
  await setImmediate();
  let saved = await store.get({ id: event.id });
  assert.deepEqual([saved.start, saved.end, saved.timeZone],
    ['2026-03-04T17:00:00.000Z', '2026-03-04T18:00:00.000Z', 'Europe/Madrid']);
  action('select').click();
  action('edit').click();
  find('[name=end]').value = '2026-03-04T11:30';
  fire(find('form'), 'submit');
  await setImmediate();
  saved = await store.get({ id: event.id });
  assert.deepEqual([saved.start, saved.end, saved.timeZone],
    ['2026-03-04T17:00:00.000Z', '2026-03-04T19:30:00.000Z', 'Europe/Madrid']);
});

test('delete needs an explicit confirmation and carries the selection revision', async (t) => {
  const { calls, action } = await mount(t);
  action('select').click();
  action('delete').click();
  assert.equal(calls.length, 1);
  action('confirm-delete').click();
  assert.deepEqual(calls[1], { name: 'calendar_delete_event', input: { eventId: item.id, etag: item.etag, currentTitle: item.title, currentStart: item.start } });
});

// A click as a mouse or a finger sends it, with its click count and time.
function clickAt(window, target, timeStamp, detail = 1) {
  const event = new window.MouseEvent('click', { bubbles: true, cancelable: true, detail });
  Object.defineProperty(event, 'timeStamp', { value: timeStamp });
  target.dispatchEvent(event);
}

const deleteQuestions = [
  ['a single event', item, ['delete']],
  ['one occurrence', { ...item, originalStart: item.start }, ['delete', 'occurrence']],
  ['a whole series', { ...item, originalStart: item.start }, ['delete', 'series']],
];

for (const [name, event, steps] of deleteQuestions) {
  test(`a double click never confirms the delete of ${name}, and a later click does`, async (t) => {
    const { action, calls, window } = await mount(t, () => ({ events: [event] }));
    action('select').click();
    for (const step of steps) clickAt(window, action(step), 1000);
    // The second click of a double click, counted by the browser.
    clickAt(window, action('confirm-delete'), 1100, 2);
    // And where the browser restarts the count on a new element: a run of quick single clicks.
    clickAt(window, action('confirm-delete'), 1400);
    clickAt(window, action('confirm-delete'), 1700);
    // A count above one is refused even when the time between the clicks is long.
    clickAt(window, action('confirm-delete'), 2500, 2);
    assert.equal(calls.length, 1);
    clickAt(window, action('confirm-delete'), 3100);
    assert.equal(calls[1].name, 'calendar_delete_event');
  });
}

for (const [name, event, steps] of deleteQuestions) {
  // A choice between occurrence and series comes first, and its second button's place must be safe.
  const expected = steps.length > 1 ? ['cancel', 'confirm-delete'] : ['confirm-delete', 'cancel'];
  test(`the delete question of ${name} shows ${expected.join(' then ')}`, async (t) => {
    const { action, find } = await mount(t, () => ({ events: [event] }));
    action('select').click();
    for (const step of steps) action(step).click();
    assert.deepEqual([...find('aside').querySelectorAll('button')].map((button) => button.dataset.action), expected);
  });
}

test('a held Enter does not confirm a delete, and a new press does', async (t) => {
  const { action, calls, window } = await mount(t);
  const enter = (target, repeat = false) => target.dispatchEvent(
    new window.KeyboardEvent('keydown', { key: 'Enter', repeat, bubbles: true, cancelable: true }));
  action('select').click();
  enter(action('delete'));
  action('confirm-delete').focus();
  enter(action('confirm-delete'), true);
  assert.equal(calls.length, 1);
  enter(action('confirm-delete'));
  assert.equal(calls[1].name, 'calendar_delete_event');
});

test('slower range responses cannot replace the newest result', async (t) => {
  const earlier = Promise.withResolvers();
  const { action, find } = await mount(t, (_, { range }) =>
    range.start.startsWith('2026-02') ? earlier.promise : { events: [item] });
  action('prev').click();
  action('next').click();
  await setImmediate();
  earlier.resolve({ events: [] });
  await setImmediate();
  assert.ok(find('[data-action="select"]').textContent.includes(item.title));
});

test('a real workspace round trip creates an event and selects its localized card', async (t) => {
  const { createCalendarStore } = await import('../lib/store.mjs');
  const list = await import('../tools/list-events.mjs');
  const create = await import('../tools/create-event.mjs');
  const store = createCalendarStore({ newId: () => 'created' });
  const tools = new Map([
    ['calendar_list_events', list.default.withWorkspace({ store })],
    ['calendar_create_event', create.default.withWorkspace({ store })],
  ]);
  const { root, action, fire, find } = await mount(t, (name, input) => tools.get(name).invoke({ input }));
  action('new').click();
  find('form').elements.title.value = 'Weekly planning';
  fire(find('form'), 'submit');
  await setImmediate();
  assert.equal(root.dataset.selected, 'created');
  assert.equal(find('aside h3').textContent, 'Weekly planning');
  assert.equal(find('[aria-pressed="true"]').closest('[data-day]').dataset.day, '2026-03-03');
  assert.equal((await store.get({ id: 'created' })).start, '2026-03-03T09:00:00.000Z');
});

test('recurring actions require a scope choice and an explicit save or delete confirmation', async t => {
  const occurrence = { ...item, originalStart: item.start };
  const { action, calls, find, fire } = await mount(t, () => ({ events: [occurrence] }));
  action('select').click();
  action('edit').click();
  assert.equal(action('occurrence').textContent, 'This occurrence');
  assert.equal(action('series').textContent, 'Whole series');
  action('occurrence').click();
  find('[name=title]').value = 'Today only';
  assert.equal(calls.length, 1);
  fire(find('form'), 'submit');
  assert.equal(calls[1].input.scope, 'occurrence');
  assert.equal(calls[1].input.occurrenceStart, item.start);
  await setImmediate();
  action('select').click();
  action('delete').click();
  action('series').click();
  assert.equal(calls.length, 3);
  action('confirm-delete').click();
  assert.deepEqual(calls[3].input, { eventId: item.id, etag: item.etag, currentTitle: item.title, currentStart: item.start, scope: 'series' });
});

test('whole series editing loads the master before confirming a change', async t => {
  const occurrence = { ...item, originalStart: item.start, title: 'Override' };
  const { action, calls, find, fire } = await mount(t, name => name === 'calendar_get_event'
    ? { event: { ...item, title: 'Master', recurrence: {}, etag: '43' } }
    : { events: [occurrence] });
  action('select').click();
  action('edit').click();
  action('series').click();
  await setImmediate();
  assert.equal(find('[name=title]').value, 'Master');
  assert.equal(calls.length, 2);
  find('[name=title]').value = 'Revised';
  fire(find('form'), 'submit');
  assert.equal(calls[2].input.scope, 'series');
  assert.equal(calls[2].input.etag, '43');
  assert.equal(Object.hasOwn(calls[2].input, 'occurrenceStart'), false);
});

test('timed editor uses workspace wall values, omits unchanged times and resolves local edits', async t => {
  const { createCalendarStore } = await import('../lib/store.mjs');
  const update = await import('../tools/update-event.mjs');
  const store = createCalendarStore();
  const timeZone = 'America/Los_Angeles';
  const event = await store.create({ event: {
    title: 'Call', start: '2026-03-03T17:00:00.123Z', end: '2026-03-03T18:00:00.123Z', timeZone,
  } });
  const tool = update.default.withWorkspace({ store, timeZone });
  const { calls, action, find, fire } = await mount(t, async (name, input) => name === 'calendar_list_events'
    ? { events: [await store.get({ id: event.id })] } : tool.invoke({ input }), timeZone);
  action('select').click();
  action('edit').click();
  const { start, end, title } = find('form').elements;
  assert.equal(start.type, 'datetime-local');
  assert.equal(start.value, '2026-03-03T09:00');
  assert.equal(end.value, '2026-03-03T10:00');
  title.value = 'Revised';
  fire(find('form'), 'submit');
  await setImmediate();
  for (const key of ['start', 'end', 'timeZone']) assert.equal(Object.hasOwn(calls[1].input, key), false);
  assert.equal((await store.get({ id: event.id })).start, event.start);
  action('edit').click();
  find('[name=start]').value = '2026-03-03T09:30';
  fire(find('form'), 'submit');
  await setImmediate();
  assert.equal((await store.get({ id: event.id })).start, '2026-03-03T17:30:00.000Z');
});

test('today restores the current week and stale scope or confirmation buttons are inert', async t => {
  const { root, calls, action, find } = await mount(t);
  action('next').click();
  await setImmediate();
  assert.equal(calls[1].input.range.start, '2026-03-09T00:00:00.000Z');
  action('today').click();
  await setImmediate();
  assert.deepEqual(calls[2], calls[0]);
  action('select').click();
  const panel = find('aside');
  root.click();
  const outer = root.ownerDocument.createElement('button');
  outer.dataset.action = 'cancel';
  root.before(outer);
  outer.append(root);
  root.click();
  assert.equal(find('aside'), panel);
  const button = root.ownerDocument.createElement('button');
  root.append(button);
  for (const key of ['series', 'occurrence', 'confirm-delete', '__proto__']) {
    button.dataset.action = key;
    button.click();
    assert.equal(find('aside'), panel);
    assert.equal(calls.length, 3);
  }
  action('cancel').click();
  assert.equal(find('aside'), null);
});

test('uses the host page timezone to load a local day', async t => {
  const { window } = new JSDOM(html);
  const root = window.document.querySelector('.jini-calendar');
  Object.assign(root.dataset, { today: '2026-03-03', view: 'day' });
  const calls = [];
  const app = mountCalendar({
    root, page: { timeZone: 'Pacific/Apia' },
    invoke(name, input) { calls.push({ name, input }); return { events: [] }; },
  });
  t.after(() => { app.destroy(); window.close(); });
  await app.ready;
  assert.deepEqual(calls, [{
    name: 'calendar_list_events',
    input: { range: { start: '2026-03-02T11:00:00.000Z', end: '2026-03-03T11:00:00.000Z', timeZone: 'Pacific/Apia' }, limit: 200 },
  }]);
});

test('host events are read-only: they cannot be dragged, and opening one hands its id to the host', async (t) => {
  const opened = [];
  const ranges = [];
  const { root, calls, find } = await mount(t, undefined, 'UTC', {
    hostEvents(range) {
      ranges.push(range);
      return [{ id: 'post-1', title: 'Scheduled post', start: '2026-03-04T00:00:00Z' }];
    },
    openHostEvent: (id) => opened.push(id),
  });
  const chip = find('.jini-calendar__host');
  assert.equal(ranges[0], calls[0].input.range);
  assert.equal(chip.closest('[data-day]').dataset.day, '2026-03-04');
  assert.equal(chip.getAttribute('draggable'), 'false');
  assert.equal(root.querySelectorAll('.jini-calendar__resize').length, 1);
  chip.click();
  assert.deepEqual(opened, ['post-1']);
  assert.equal(find('.jini-calendar__panel'), null);
  assert.equal(calls.length, 1);
});

test('a host event failure keeps its text and code and leaves the calendar events in place', async (t) => {
  const { find } = await mount(t, undefined, 'UTC', {
    hostEvents() { throw Object.assign(new Error('queue offline'), { code: 'QUEUE_DOWN' }); },
  });
  assert.equal(find('[role="status"]').textContent, 'Some events could not be loaded: queue offline (QUEUE_DOWN)');
  assert.ok(find('.jini-calendar__event'));
});

test('a host that never answers is given up on, and the calendar events still show', async (t) => {
  const { find } = await mount(t, undefined, 'UTC', { hostEvents: () => new Promise(() => {}), hostEventsTimeoutMs: 1 });
  assert.equal(find('[role="status"]').textContent,
    'Some events could not be loaded: the host did not answer within 0.001 seconds (HOST_EVENTS_TIMEOUT)');
  assert.ok(find('.jini-calendar__event'));
});

test('a delete question starts on the button that keeps the event, so another Enter never deletes', async (t) => {
  for (const [events, scope] of [[[item]], [[{ ...item, originalStart: item.start }], 'occurrence'], [[{ ...item, originalStart: item.start }], 'series']]) {
    const { action, find, window, calls } = await mount(t, () => ({ events }));
    const enter = (repeat) => window.document.activeElement.dispatchEvent(
      new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, repeat }));
    action('select').click();
    action('delete').focus();
    enter(false);
    if (scope) {
      action(scope).focus();
      enter(false);
    }
    assert.equal(window.document.activeElement, find('aside [data-action="cancel"]'), scope);
    enter(true);
    enter(false);
    await setImmediate();
    assert.equal(calls.length, 1, scope);
  }
});

test('closing a panel puts the focus back on what opened it', async (t) => {
  const { action, find, window } = await mount(t);
  const escape = () => window.document.activeElement.dispatchEvent(
    new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  const focused = () => window.document.activeElement;
  for (const close of [() => action('cancel').click(), escape]) {
    action('select').click();
    close();
    assert.equal(focused(), action('select'));
  }
  const date = '[data-day="2026-03-04"] > button[data-action="new"]';
  for (const opener of [date, '.jini-calendar__toolbar [data-action="new"]']) {
    find(opener).click();
    find('form [data-action="cancel"]').click();
    assert.equal(focused(), find(opener), opener);
  }
  // Somebody who has moved on to another control stays there.
  action('select').click();
  action('next').focus();
  escape();
  assert.equal(focused(), action('next'));
});

test('after a delete the focus goes to the view list, not to nowhere and not from elsewhere', async (t) => {
  for (const movedAway of [false, true]) {
    let events = [item];
    const { action, find, window } = await mount(t, (name) => {
      if (name !== 'calendar_delete_event') return { events };
      events = [];
      return {};
    });
    action('select').click();
    action('delete').click();
    action('confirm-delete').focus();
    action('confirm-delete').click();
    const outside = window.document.body.appendChild(window.document.createElement('button'));
    if (movedAway) outside.focus();
    await setImmediate();
    assert.equal(window.document.activeElement, movedAway ? outside : find('select[data-view]'));
  }
});

test('a saved form returns the focus to what opened it, and a refused one leaves it alone', async (t) => {
  let refusal;
  const { action, find, fire, window } = await mount(t, (name) => {
    if (name === 'calendar_list_events') return { events: [item] };
    return refusal ? { error: refusal } : { event: item };
  });
  const focused = () => window.document.activeElement;
  const save = async () => {
    fire(find('form'), 'submit');
    await setImmediate();
  };
  const date = '[data-day="2026-03-04"] > button[data-action="new"]';
  find(date).click();
  find('form').elements.title.value = 'Planning';
  await save();
  assert.equal(focused(), find(date));

  action('select').click();
  action('edit').click();
  refusal = 'CONFLICT';
  const title = focused();
  await save();
  assert.equal(focused(), title);
  refusal = undefined;
  await save();
  assert.equal(focused(), action('select'));

  action('select').click();
  action('edit').click();
  const outside = window.document.body.appendChild(window.document.createElement('button'));
  fire(find('form'), 'submit');
  outside.focus();
  await setImmediate();
  assert.equal(focused(), outside);
});


// Presses a key on the focused control and lets it up wherever the focus has got to, as a person does.
function tap(window, name) {
  const down = { key: name, bubbles: true, cancelable: true };
  window.document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', down));
  window.document.activeElement.dispatchEvent(new window.KeyboardEvent('keyup', down));
}

const date = '[data-day="2026-03-04"] > button[data-action="new"]';
// The presses before the one under test, that one, and where it has to leave the focus.
const panelPresses = [
  ['Edit', [], ['select'], '[data-action="edit"]', 'form input[name="title"]'],
  ['Close', [], ['select'], 'aside [data-action="cancel"]', '[data-action="select"]'],
  ['Cancel of a new event', [], [date], 'form [data-action="cancel"]', date],
  ['Cancel of an edit', [], ['select', '[data-action="edit"]'], 'form [data-action="cancel"]', '[data-action="select"]'],
  ['Cancel of a delete question', [], ['select', '[data-action="delete"]'], 'aside [data-action="cancel"]', '[data-action="select"]'],
  ['Delete of a repeating event', [{ ...item, originalStart: item.start }], ['select'], '[data-action="delete"]',
    '[data-action="occurrence"]'],
];

for (const [name, events, before, pressed, lands] of panelPresses) {
  test(`${name}: Space leaves the focus where Enter does`, async (t) => {
    for (const name of ['Enter', ' ']) {
      const { find, window } = await mount(t, () => ({ events: events.length ? events : [item] }));
      for (const step of before) find(step === 'select' ? '[data-action="select"]' : step).click();
      find(pressed).focus();
      tap(window, name);
      await released();
      assert.equal(window.document.activeElement, find(lands), JSON.stringify(name));
    }
  });
}

test('Escape while a panel button is held closes the panel at once', async (t) => {
  for (const type of ['pointerdown', 'keydown']) {
    const { action, find, window } = await mount(t);
    action('select').click();
    const close = action('cancel');
    close.focus();
    if (type === 'keydown') key(window, close, type);
    else pointer(window, close, type);
    close.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(find('.jini-calendar__panel'), null, type);
    assert.equal(window.document.activeElement, action('select'), type);
  }
});

test('the reply that ends a delete is drawn while Space is still down', async (t) => {
  let events = [item];
  const { action, find, window } = await mount(t, (name) => {
    if (name !== 'calendar_delete_event') return { events };
    events = [];
    return {};
  });
  action('select').click();
  action('delete').click();
  action('confirm-delete').focus();
  key(window, action('confirm-delete'), 'keydown');
  await setImmediate();
  assert.equal(find('.jini-calendar__panel'), null);
  assert.equal(window.document.activeElement, find('select[data-view]'));
});

test('a control kept over the hours is focused with the hours at the top, so the page scrolls to it', async (t) => {
  const { find, window } = await mount(t);
  withHourHeights(window);
  const at = [];
  const { focus } = window.HTMLElement.prototype;
  window.HTMLElement.prototype.focus = function (options) {
    if (this.matches('button[data-date]')) at.push(find('.jini-calendar__grid').scrollTop);
    focus.call(this, options);
  };
  find(date).click();
  find('.jini-calendar__grid').scrollTop = 300;
  find('form [data-action="cancel"]').click();
  assert.deepEqual(at, [0]);
  assert.equal(find('.jini-calendar__grid').scrollTop, 300);
});

// True while the browser would still go back or forward.
const historyKey = (window, target, name = 'ArrowLeft') => target.dispatchEvent(
  new window.KeyboardEvent('keydown', { key: name, altKey: true, bubbles: true, cancelable: true }));

test('Alt+Left stays on the page where a moved card left the focus, and not on a date tabbed to', async (t) => {
  let event = item;
  const { action, find, window } = await mount(t, (name, input) => {
    if (name !== 'calendar_update_event') return { events: event.start < '2026-03-04' ? [event] : [] };
    event = { ...event, start: `${input.start}Z`, end: '2026-03-04T10:00:00Z' };
    return { event };
  }, 'UTC', { view: 'day' });
  find(dateOfDay).focus();
  assert.equal(historyKey(window, find(dateOfDay)), true);
  action('select').focus();
  moveRight(window, action('select'));
  await setImmediate();
  assert.equal(window.document.activeElement, find(dateOfDay));
  assert.equal(historyKey(window, find(dateOfDay)), false);
  assert.equal(historyKey(window, find(dateOfDay), 'ArrowRight'), false);
  action('next').focus();
  assert.equal(historyKey(window, action('next')), true);
  find(dateOfDay).focus();
  assert.equal(historyKey(window, find(dateOfDay)), true);
});

test('Alt+Left stays on the page while a keyboard move is saved, and on a card behind a form', async (t) => {
  let answer;
  const { action, window } = await mount(t, (name) => {
    if (name !== 'calendar_update_event') return { events: [item] };
    return new Promise((resolve) => { answer = () => resolve({ event: item }); });
  });
  const { body } = window.document;
  assert.equal(historyKey(window, body), true);
  moveRight(window, action('select'));
  // The held page is inert, which in a browser takes the focus off the card.
  assert.equal(historyKey(window, body), false);
  assert.equal(historyKey(window, action('select')), false);
  answer();
  await setImmediate();
  assert.equal(historyKey(window, body), true);
  action('new').click();
  assert.equal(historyKey(window, action('select')), false);
});

test('choosing hours into the next day scrolls only to the hour being chosen', async (t) => {
  const { find, window } = await mount(t);
  withHourHeights(window);
  const scrolled = [];
  window.Element.prototype.scrollIntoView = function () {
    scrolled.push([this.closest('[data-day]').dataset.day, this.dataset.hour]);
  };
  const column = (day) => find(`[data-day="${day}"] .jini-calendar__timed`);
  const at = (target, type, hour) => target.dispatchEvent(new window.MouseEvent(type,
    { bubbles: true, cancelable: true, button: 0, buttons: 1, clientY: hour * 48 }));
  at(column('2026-03-03'), 'pointerdown', 12);
  at(column('2026-03-04'), 'pointermove', 13);
  assert.deepEqual(scrolled, [['2026-03-04', '13']]);
  at(column('2026-03-04'), 'pointercancel', 13);
  scrolled.length = 0;
  column('2026-03-02').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  assert.deepEqual(scrolled, [['2026-03-02', '9']]);
});

test('dragging selected text of the panel is left to the browser', async (t) => {
  const { action, find, window } = await mount(t);
  const errors = [];
  window.addEventListener('error', (event) => errors.push(event.message));
  action('select').click();
  const text = find('.jini-calendar__panel h3').firstChild;
  const drag = new window.Event('dragstart', { bubbles: true, cancelable: true });
  assert.equal(text.dispatchEvent(drag), true);
  assert.deepEqual(errors, []);
});

test('a host refresh waits for its updated cards while a form button is held', { timeout: 10_000 }, async (t) => {
  let events = [item];
  const { app, action, find, window } = await mount(t, () => ({ events }));
  action('new').click();
  const cancel = find('form [data-action="cancel"]');
  pointer(window, cancel, 'pointerdown');
  events = [];
  let finished = false;
  const reload = app.refresh().then(result => { finished = true; return result; });
  await setImmediate();
  assert.ok(action('select'));
  assert.equal(finished, false);
  pointer(window, cancel, 'pointerup');
  assert.equal(await reload, true);
  assert.equal(action('select'), null);
  assert.equal(find('form [data-action="cancel"]'), cancel);
});

test('ready waits for the first loaded cards when a form button is held', { timeout: 10_000 }, async (t) => {
  const { window } = new JSDOM(html);
  const root = window.document.querySelector('.jini-calendar');
  Object.assign(root.dataset, { today: '2026-03-03', view: 'week' });
  const app = mountCalendar({ root, invoke: () => ({ events: [item] }) }, { timeZone: 'UTC' });
  t.after(() => { app.destroy(); window.close(); });
  // The toolbar is disabled during loading, but the keyboard can open a time slot.
  root.querySelector('.jini-calendar__timed').dispatchEvent(
    new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  const cancel = root.querySelector('form [data-action="cancel"]');
  pointer(window, cancel, 'pointerdown');
  let finished = false;
  const ready = app.ready.then(() => { finished = true; });
  await setImmediate();
  assert.equal(finished, false);
  pointer(window, cancel, 'pointerup');
  await ready;
  assert.ok(root.querySelector('[data-action="select"]'));
});

test('list tool host events render as read-only cards with a source label and link', async (t) => {
  const published = {
    id: 'event', title: 'Upcoming announcement', start: '2026-03-03T11:00:00Z', allDay: false,
    readOnly: true, sourceId: 'posts', sourceLabel: 'Posts', label: 'Draft', href: '/records/one',
  };
  const { find, calls } = await mount(t, () => ({ events: [item, published] }));
  assert.equal(find('[data-action="select"]').dataset.source, 'workspace');
  const host = find('[data-action="host"]');
  assert.equal(host.dataset.source, 'posts');
  assert.equal(host.draggable, false);
  host.click();
  assert.equal(find('aside h3').textContent, published.title);
  assert.equal(find('aside .jini-calendar__note').textContent, 'Draft');
  assert.equal(find('aside a').getAttribute('href'), '/records/one');
  assert.equal(find('aside [data-action="edit"]'), null);
  assert.equal(find('aside [data-action="delete"]'), null);
  assert.deepEqual(calls.map(call => call.name), ['calendar_list_events']);
});
