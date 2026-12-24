import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import { mountCalendar } from '../ui/calendar.mjs';
import { renderCalendarFragment } from '../ui/fragment.mjs';
import { clampTitles, daySpan, layoutDay } from '../ui/timeline.mjs';

const html = await readFile(new URL('../ui/calendar.html', import.meta.url), 'utf8');
const timed = (id, start, end, extra) => ({ id, title: id, start, end, allDay: false, etag: '1', ...extra });
const span = (start, end, day = '2026-03-03') => daySpan({
  start, end, minutes: (Date.parse(end + 'Z') - Date.parse(start + 'Z')) / 60_000,
}, day);

test('a span starts at the real minute and lasts as long as the event, clipped to its day', () => {
  assert.deepEqual(span('2026-03-03T09:20:00', '2026-03-03T12:20:00'), { start: 560, end: 740 });
  const [start, end] = ['2026-03-02T22:00:00', '2026-03-04T02:00:00'];
  assert.deepEqual(span(start, end, '2026-03-02'), { start: 1320, end: 1440 });
  assert.deepEqual(span(start, end, '2026-03-03'), { start: 0, end: 1440 });
  assert.deepEqual(span(start, end, '2026-03-04'), { start: 0, end: 120 });
  assert.deepEqual(span('2026-03-03T23:00:00', '2026-03-04T00:00:00'), { start: 1380, end: 1440 });
});

test('event cards are filled differently from the today column they sit on', async () => {
  const css = await readFile(new URL('../ui/calendar.css', import.meta.url), 'utf8');
  const fill = (selector) => css.split(`\n${selector} {`)[1].split('}')[0].match(/background: ([^;]+);/)[1];
  assert.notEqual(fill('.jini-calendar button.jini-calendar__event'),
    fill('.jini-calendar__day[data-today="true"]:not([data-outside="true"])'));
  assert.match(css, /--jini-calendar-card: color-mix\(/);
  // The fills are faint, so the card's edge is what has to stand out.
  assert.match(css, /button\.jini-calendar__event:not\(\.jini-calendar__host\) \{[^}]*box-shadow: inset 0 0 0 1px var\(--jini-calendar-source, var\(--jini-calendar-accent\)\);/);
});

test('hours are compact, and a short card sets its line close enough to fit a quarter hour', async () => {
  const css = await readFile(new URL('../ui/calendar.css', import.meta.url), 'utf8');
  assert.match(css, /--jini-calendar-hour: calc\(3 \* var\(--jini-space-4, 1rem\)\);/);
  assert.match(css, /\[data-short\] > button\.jini-calendar__event \{[^}]*line-height: 1;/);
});

test('very short events keep a readable height without leaving the day', () => {
  assert.deepEqual(span('2026-03-03T09:00:00', '2026-03-03T09:01:00'), { start: 540, end: 570 });
  assert.deepEqual(span('2026-03-03T23:59:00', '2026-03-04T00:00:00'), { start: 1410, end: 1440 });
});

test('buttons are at least 24px tall, whatever their text size', async () => {
  const css = await readFile(new URL('../ui/calendar.css', import.meta.url), 'utf8');
  assert.match(css, /\.jini-calendar :is\(button, select\) \{[^}]*min-block-size: 1\.5rem;/);
});

test('a bad or missing end or length still gives a span that can be drawn', () => {
  for (const event of [
    { start: '2026-03-03T09:00:00', end: '2026-03-03T08:00:00', minutes: -60 },
    { start: '2026-03-03T09:00:00', end: '2026-03-02T23:00:00' },
    { start: '2026-03-03T09:00:00', end: '2026-03-03T09:00:00' },
    { start: '2026-03-03T09:00:00', end: null },
    { start: '2026-03-03T09:00:00' },
  ]) assert.deepEqual(daySpan(event, '2026-03-03'), { start: 540, end: 570 });
});

test('an event across the repeated hour is drawn with its elapsed length', () => {
  // 01:30 summer time to 01:15 standard time is 45 minutes.
  assert.deepEqual(daySpan({ start: '2026-11-01T01:30:00', end: '2026-11-01T01:15:00', minutes: 45 }, '2026-11-01'),
    { start: 90, end: 135 });
});

const layout = (...spans) => layoutDay(spans.map(([start, end]) => ({ start, end })))
  .map(({ column, width, columns }) => [column, width, columns]);

test('overlapping events sit side by side and others keep the full width', () => {
  // A long meeting, two that overlap it in turn, then one that only touches its end.
  assert.deepEqual(layout([540, 720], [570, 600], [600, 690], [720, 780]),
    [[0, 1, 2], [1, 1, 2], [1, 1, 2], [0, 1, 1]]);
  // Three at once; a later one in the same group widens over the columns that are free.
  assert.deepEqual(layout([0, 120], [0, 60], [0, 60], [60, 120]), [[0, 1, 3], [1, 1, 3], [2, 1, 3], [1, 2, 3]]);
  assert.deepEqual(layout(), []);
});

test('no two overlapping events share a column', () => {
  const spans = Array.from({ length: 60 }, (_, i) => ({ start: (i * 37) % 600, end: (i * 37) % 600 + 15 + (i * 53) % 200 }))
    .sort((a, b) => a.start - b.start);
  const placed = layoutDay(spans);
  for (const [i, a] of placed.entries()) {
    for (const b of placed.slice(i + 1)) {
      if (a.start >= b.end || b.start >= a.end) continue;
      assert.ok(a.column + a.width <= b.column || b.column + b.width <= a.column, JSON.stringify([a, b]));
    }
  }
});

test('the fragment lays out calendar and host events together, in time order and in the calendar zone', () => {
  const fragment = JSDOM.fragment(renderCalendarFragment({
    today: '2026-03-03', view: 'day', timeZone: 'Europe/Berlin', locale: 'en-GB',
    events: [timed('later', '2026-03-03T10:00:00Z', '2026-03-03T11:00:00Z'), timed('first', '2026-03-03T08:15:00Z', '2026-03-03T10:30:00Z')],
    hostEvents: [{ id: 'post', title: 'post', start: '2026-03-03T09:00:00Z' }],
  }));
  const cards = [...fragment.querySelectorAll('.jini-calendar__timed > .jini-calendar__entry')];
  assert.deepEqual(cards.map(({ dataset }) => [dataset.start, dataset.end, dataset.column, dataset.columns]),
    [['555', '690', '0', '2'], ['600', '630', '1', '2'], ['660', '720', '1', '2']]);
  assert.deepEqual(cards.map(card => card.querySelector('button').title), ['first, 09:15', 'post, 10:00', 'later, 11:00']);
  assert.doesNotMatch(fragment.querySelector('.jini-calendar__timed').innerHTML, /\sstyle=/);
});

test('a short card keeps its title on its one line and in its accessible name', () => {
  const fragment = JSDOM.fragment(renderCalendarFragment({
    today: '2026-03-03', view: 'day', timeZone: 'UTC', locale: 'en-GB',
    events: [timed('call', '2026-03-03T09:00:00Z', '2026-03-03T09:15:00Z'), timed('long', '2026-03-03T11:00:00Z', '2026-03-03T12:00:00Z')],
  }));
  const [short, long] = fragment.querySelectorAll('.jini-calendar__timed > .jini-calendar__entry');
  assert.equal(short.querySelector('.jini-calendar__label').textContent, 'call 09:00');
  assert.equal(short.querySelector('button').title, 'call, 09:00');
  assert.ok(short.hasAttribute('data-short'));
  assert.equal(long.querySelector('.jini-calendar__label').textContent, '11:00 long');
  assert.ok(!long.hasAttribute('data-short'));
});

test('month and list cards carry no time layout', () => {
  for (const view of ['month', 'list']) {
    const fragment = JSDOM.fragment(renderCalendarFragment({
      today: '2026-03-03', view, timeZone: 'UTC', events: [timed('a', '2026-03-03T09:00:00Z', '2026-03-03T10:00:00Z')],
    }));
    assert.equal(fragment.querySelector('[data-start], .jini-calendar__label, .jini-calendar__timed'), null);
  }
});

async function mount(t, {
  now = '2026-03-03T10:40:30Z', view = 'week', today, events = [], timeZone = 'UTC',
  layout = { hour: 40, row: 0 }, observer, saved,
} = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse(now) });
  const { window } = new JSDOM(html);
  const root = window.document.querySelector('.jini-calendar');
  Object.assign(root.dataset, { view }, today && { today });
  // jsdom has no layout: give hour cells a height, 40px unless a test changes it, and every column
  // a top of 0.
  window.Element.prototype.getBoundingClientRect = function () {
    return { top: 0, height: this.matches('[data-hour]') ? layout.hour : 0 };
  };
  Object.defineProperty(window.HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => layout.row });
  if (observer) window.ResizeObserver = observer;
  const calls = [];
  const app = mountCalendar({ root, invoke(name, input) { calls.push({ name, input }); return { events, event: saved }; } },
    { timeZone, locale: 'en-GB' });
  t.after(() => { app.destroy(); window.close(); });
  await app.ready;
  const find = (selector) => root.querySelector(selector);
  const line = () => find('.jini-calendar__now');
  const minute = () => line().style.getPropertyValue('--jini-calendar-start');
  const fire = (target, type, clientY) => target.dispatchEvent(
    new window.MouseEvent(type, { bubbles: true, cancelable: true, clientY }));
  return { app, root, window, calls, find, line, minute, fire };
}

test('the current-time line is on today in the calendar zone and moves each minute until destroyed', async (t) => {
  const { app, root, line, minute } = await mount(t, { timeZone: 'Asia/Kolkata' });
  assert.equal(root.querySelectorAll('.jini-calendar__now').length, 1);
  assert.equal(line().closest('[data-day]').dataset.day, '2026-03-03');
  assert.equal(minute(), String(16 * 60 + 10));
  t.mock.timers.tick(29_999);
  assert.equal(minute(), '970');
  t.mock.timers.tick(1);
  assert.equal(minute(), '971');
  t.mock.timers.tick(60_000);
  assert.equal(minute(), '972');
  const kept = line();
  app.destroy();
  t.mock.timers.tick(600_000);
  assert.equal(kept.style.getPropertyValue('--jini-calendar-start'), '972');
});

test('a page that returns to view updates the line at once', async (t) => {
  const { window, minute } = await mount(t);
  t.mock.timers.setTime(Date.parse('2026-03-03T14:05:00Z'));
  window.document.dispatchEvent(new window.Event('visibilitychange'));
  assert.equal(minute(), '845');
});

test('at midnight the line and today move to the next column without discarding an open form', async (t) => {
  const { root, find, line, minute } = await mount(t, { now: '2026-03-03T23:59:30Z' });
  find('[data-action="new"]').click();
  find('[name=title]').value = 'Draft';
  t.mock.timers.tick(30_000);
  assert.equal(line().closest('[data-day]').dataset.day, '2026-03-04');
  assert.equal(minute(), '0');
  assert.equal(root.dataset.today, '2026-03-04');
  assert.deepEqual([...root.querySelectorAll('[data-day][data-today="true"]')].map(cell => cell.dataset.day), ['2026-03-04']);
  assert.equal(find('[name=title]').value, 'Draft');
});

test('a today set by the host stays put, and a range without the real day has no line', async (t) => {
  const { root, line, find } = await mount(t, { now: '2026-03-03T23:59:30Z', today: '2026-03-03' });
  t.mock.timers.tick(30_000);
  assert.equal(root.dataset.today, '2026-03-03');
  assert.equal(line().closest('[data-day]').dataset.day, '2026-03-04');
  find('[data-action="next"]').click();
  await setImmediate();
  assert.equal(line(), null);
});

test('month view has no line', async (t) => {
  const { line } = await mount(t, { view: 'month' });
  assert.equal(line(), null);
});

const meeting = timed('meeting', '2026-03-03T09:00:00Z', '2026-03-03T12:00:00Z');

test('mounting applies each card position, keeps quiet days readable and widens a crowded one', async (t) => {
  const other = timed('other', '2026-03-03T09:30:00Z', '2026-03-03T10:00:00Z');
  const { find } = await mount(t, { events: [meeting, other] });
  const card = find('[data-start="570"]');
  assert.equal(card.style.getPropertyValue('--jini-calendar-end'), '600');
  assert.equal(card.style.getPropertyValue('--jini-calendar-column'), '1');
  assert.equal(card.style.getPropertyValue('--jini-calendar-columns'), '2');
  assert.ok(card.hasAttribute('data-placed'));
  const tracks = find('.jini-calendar__grid').style.getPropertyValue('--jini-calendar-tracks');
  assert.equal(tracks.match(/minmax\(10rem, 1fr\)/g).length, 1);
  assert.equal(tracks.match(/minmax\(6rem, 1fr\)/g).length, 6);
});

test('a resize preview keeps the column of its event, and a day without its card takes the whole width', async (t) => {
  const other = timed('other', '2026-03-03T09:30:00Z', '2026-03-03T10:00:00Z');
  const { find, fire } = await mount(t, { events: [meeting, other] });
  const lane = (day) => ['column', 'width', 'columns']
    .map((key) => find(`[data-day="${day}"] .jini-calendar__draft`).style.getPropertyValue(`--jini-calendar-${key}`));
  fire(find('[data-resize="1"]'), 'dragstart', 10 * 40);
  fire(find('[data-day="2026-03-04"] [data-hour="1"]'), 'dragover', 1.2 * 40);
  assert.deepEqual(lane('2026-03-03'), ['1', '1', '2']);
  assert.deepEqual(lane('2026-03-04'), ['', '', '']);
});

test('an open event has buttons that move its end by half an hour, and stays open', async (t) => {
  const { find, calls } = await mount(t, { events: [meeting], saved: meeting });
  find('[data-action="select"]').click();
  find('[data-action="end-later"]').click();
  await setImmediate();
  assert.deepEqual([calls[1].name, calls[1].input.end], ['calendar_update_event', '2026-03-03T12:30:00']);
  assert.ok(find('aside [data-action="end-earlier"]'));
});

test('a slip on the resize handle changes nothing, and a drag moves the end by the distance moved', async (t) => {
  const quarter = timed('quarter', '2026-03-03T10:00:00Z', '2026-03-03T10:15:00Z');
  const { find, root, calls, fire } = await mount(t, { events: [quarter], saved: quarter });
  const column = () => find('[data-day="2026-03-03"] [data-hour="0"]');
  // Pressed at 418px; the browser reports the drag's start a little later.
  const drag = (start, to) => {
    fire(find('[data-resize]'), 'pointerdown', 418);
    fire(find('[data-resize]'), 'dragstart', start);
    fire(column(), 'dragover', to);
    const drawn = [...root.querySelectorAll('.jini-calendar__draft')].map((box) => box.textContent);
    fire(column(), 'drop', to);
    return drawn;
  };
  // 5px up, then 5px down.
  assert.deepEqual(drag(414, 413), []);
  assert.deepEqual(drag(422, 423), []);
  await setImmediate();
  assert.equal(calls.length, 1);
  // 25px from the press is 37 minutes: the half-hour line nearest to 10:52 is 11:00.
  assert.deepEqual(drag(428, 443), ['10:00 \u2013 11:00']);
  assert.equal(calls[1].input.end, '2026-03-03T11:00:00');
});

// A 2x screen presses on half pixels and drags on whole ones. An hour here is 40px.
test('a press on a half pixel counts exactly 15 minutes and exactly half way as such', async (t) => {
  const hour = timed('hour', '2026-03-03T10:00:00Z', '2026-03-03T11:00:00Z');
  const { find, calls, fire } = await mount(t, { events: [hour], saved: hour });
  for (const [pixels, end] of [[10, '11:30'], [30, '12:00']]) {
    fire(find('[data-resize]'), 'pointerdown', 418.5);
    fire(find('[data-resize]'), 'dragstart', 418);
    fire(find('[data-day="2026-03-03"] [data-hour="0"]'), 'drop', 418 + pixels);
    await setImmediate();
    assert.equal(calls.findLast((call) => call.name === 'calendar_update_event')?.input.end,
      `2026-03-03T${end}:00`, `${pixels}px`);
  }
});

test('a week listed without hours marks the days a resize would cover, and draws no block', async (t) => {
  const { find, root, fire } = await mount(t, { events: [meeting], layout: { hour: 0, row: 0 } });
  fire(find('[data-resize]'), 'dragstart', 0);
  fire(find('[data-day="2026-03-04"] .jini-calendar__timed'), 'dragover', 0);
  assert.deepEqual([...root.querySelectorAll('.jini-calendar__day[data-picked]')].map((cell) => cell.dataset.day),
    ['2026-03-03', '2026-03-04']);
  assert.equal(root.querySelectorAll('.jini-calendar__draft').length, 0);
});

test('the date row is no drop target for a timed end, and a drop there saves nothing', async (t) => {
  const { find, root, calls, fire } = await mount(t, { events: [meeting] });
  const boxes = () => root.querySelectorAll('.jini-calendar__draft').length;
  fire(find('[data-resize]'), 'dragstart', 480);
  for (const day of ['2026-03-03', '2026-03-04']) {
    fire(find('[data-day="2026-03-03"] [data-hour="0"]'), 'dragover', 560);
    assert.equal(boxes(), 1);
    // True: the event was not taken, so the browser offers no drop.
    assert.equal(fire(find(`[data-day="${day}"] > button[data-action="new"]`), 'dragover', 0), true);
    assert.equal(boxes(), 0);
  }
  fire(find('[data-day="2026-03-04"] > button[data-action="new"]'), 'drop', 0);
  await setImmediate();
  assert.equal(calls.length, 1);
  assert.notEqual(find('[role="status"]').textContent, 'Event saved.');
});

// A drop let go before the next dragover is lost where dragenter was not accepted.
test('dragenter takes the same places as dragover, for moving and resizing', async (t) => {
  const offsite = { id: 'offsite', title: 'offsite', start: '2026-03-03', end: '2026-03-04', allDay: true, etag: '1' };
  const { find, fire } = await mount(t, { events: [offsite, meeting] });
  // False: the event was taken, so the browser offers a drop.
  const taken = (selector) => ['dragenter', 'dragover'].map((type) => !fire(find(selector), type, 480));
  const hour = '[data-day="2026-03-04"] [data-hour="0"]';
  const allDay = '[data-day="2026-03-04"] .jini-calendar__allday';
  const date = '[data-day="2026-03-04"] > button[data-action="new"]';
  const off = '.jini-calendar__weekdays';
  assert.deepEqual(taken(hour), [false, false]);
  fire(find('[data-action="select"][data-index="1"]'), 'dragstart', 400);
  for (const place of [hour, allDay, date]) assert.deepEqual(taken(place), [true, true], place);
  assert.deepEqual(taken(off), [false, false]);
  fire(find('[data-action="select"][data-index="1"]'), 'dragend', 0);
  // A timed end has no place on the date or all-day rows.
  fire(find('[data-resize="1"]'), 'dragstart', 480);
  assert.deepEqual(taken(hour), [true, true]);
  for (const place of [allDay, date, off]) assert.deepEqual(taken(place), [false, false], place);
});

test('the new end is not drawn while the pointer is outside every day, and is again on return', async (t) => {
  const { find, root, fire } = await mount(t, { events: [meeting] });
  const boxes = () => root.querySelectorAll('.jini-calendar__draft').length;
  const over = () => fire(find('[data-day="2026-03-03"] [data-hour="0"]'), 'dragover', 560);
  fire(find('[data-resize]'), 'dragstart', 480);
  const leaving = [
    () => fire(find('.jini-calendar__weekdays'), 'dragover', 0),
    // Out of the calendar altogether.
    () => fire(find('[data-day="2026-03-03"]'), 'dragleave', 0),
  ];
  for (const leave of leaving) {
    over();
    assert.equal(boxes(), 1);
    leave();
    assert.equal(boxes(), 0);
  }
  over();
  assert.equal(boxes(), 1);
});

test('a title is clamped to the whole lines its card has room for', () => {
  const styles = new Map([['card', { paddingBlockStart: '2px', paddingBlockEnd: '4px' }]]);
  const label = (height) => {
    const set = {};
    const span = { set, style: { setProperty: (name, value) => { set[name] = value; } } };
    span.parentElement = { clientHeight: height };
    styles.set(span, { lineHeight: '14px' });
    styles.set(span.parentElement, styles.get('card'));
    return span;
  };
  // 41px of card leaves 35px, two lines; 10px leaves none, so nothing is set.
  const labels = [label(41), label(10)];
  clampTitles({
    ownerDocument: { defaultView: { getComputedStyle: (element) => styles.get(element) } },
    querySelectorAll: () => labels,
  });
  assert.deepEqual(labels.map((span) => span.set), [{ '--jini-calendar-lines': '2' }, {}]);
});

test('showing the resize handle leaves the title where it was', async () => {
  const sheet = await readFile(new URL('../ui/calendar.css', import.meta.url), 'utf8');
  const rules = [...sheet.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)];
  const shown = rules.filter(([, selectors]) => /:(hover|focus-within)/.test(selectors) && /jini-calendar__entry/.test(selectors));
  assert.ok(shown.length > 0);
  for (const [, selectors, body] of shown) assert.doesNotMatch(body, /padding|margin|inline-size/, selectors.trim());
  assert.match(sheet, /-webkit-line-clamp: var\(--jini-calendar-lines, none\);/);
});

test('a one-line card keeps the room of its resize handle, shown or not', async () => {
  const sheet = await readFile(new URL('../ui/calendar.css', import.meta.url), 'utf8');
  const width = sheet.match(/\.jini-calendar__entry \.jini-calendar__resize \{[^}]*inline-size: 1\.75em;/);
  assert.ok(width);
  assert.match(sheet, /\n\.jini-calendar__entry:not\(\[data-placed\]\) > button\.jini-calendar__event:has\(\+ \.jini-calendar__resize\) \{\s*padding-inline-end: calc\(1\.75em \+ \.125rem\);/);
});

test('a focused card has a 2px ring of its own inside it, over the resize handle', async () => {
  const sheet = await readFile(new URL('../ui/calendar.css', import.meta.url), 'utf8');
  const rule = (end) => sheet.split(`\n.jini-calendar__entry:has(> .jini-calendar__event${end})::after {`)[1].split('}')[0];
  assert.match(rule(':focus-visible'), /inset: 0;\s*border: \.125rem solid var\(--jini-calendar-ink\);/);
  assert.match(rule(':focus-visible'), /z-index: 3;/);
  assert.match(rule('[aria-pressed="true"]:focus-visible'), /border-color: var\(--jini-calendar-on-accent\);/);
});

test('the current-time line passes behind the cards, and its dot stays above them', async () => {
  const sheet = await readFile(new URL('../ui/calendar.css', import.meta.url), 'utf8');
  const rule = (selector) => sheet.split(`\n${selector} {`)[1].split('}')[0];
  assert.match(rule('.jini-calendar__timed > .jini-calendar__entry[data-placed]'), /z-index: 1;/);
  assert.doesNotMatch(rule('.jini-calendar__now'), /z-index/);
  assert.match(rule('.jini-calendar__now::before'), /z-index: 2;/);
});

test('dragging a long event by its middle moves it by the hours dragged', async (t) => {
  const { find, calls, fire } = await mount(t, { events: [meeting] });
  // Picked up in its 10:00 hour, dropped on another card's column at 14:00.
  const card = find('[data-action="select"]');
  fire(card, 'dragstart', 10.5 * 40);
  fire(find('[data-day="2026-03-04"] [data-hour="0"]'), 'drop', 14.2 * 40);
  assert.equal(calls[1].input.start, '2026-03-04T12:30:00');
});

test('dropping onto a card takes the hour under the pointer', async (t) => {
  const other = timed('other', '2026-03-04T13:00:00Z', '2026-03-04T17:00:00Z');
  const { find, calls, fire } = await mount(t, { events: [meeting, other] });
  fire(find('[data-action="select"][data-index="0"]'), 'dragstart', 9.5 * 40);
  fire(find('[data-action="select"][data-index="1"]'), 'drop', 15.5 * 40);
  assert.equal(calls[1].input.start, '2026-03-04T15:00:00');
});

test('a new range opens near now; redrawing the same range keeps the reader position', async (t) => {
  const later = timed('later', '2026-03-11T09:00:00Z', '2026-03-11T10:00:00Z');
  const { find } = await mount(t, { events: [meeting, later] });
  const grid = () => find('.jini-calendar__grid');
  // An hour before 10:40, at 40px an hour.
  assert.equal(grid().scrollTop, (9 + 40 / 60) * 40);
  grid().scrollTop = 700;
  find('[data-action="select"]').click();
  assert.equal(grid().scrollTop, 700);
  find('[data-action="next"]').click();
  await setImmediate();
  // The next week holds no today, so its first event leads.
  assert.equal(grid().scrollTop, 9 * 40);
  find('[data-action="next"]').click();
  await setImmediate();
  assert.equal(grid().scrollTop, 8 * 40);
});

test('dragging the second day of an overnight event moves the whole event by the distance dragged', async (t) => {
  const overnight = timed('overnight', '2026-03-03T22:00:00Z', '2026-03-04T02:00:00Z');
  const { find, calls, fire } = await mount(t, { events: [overnight] });
  fire(find('[data-day="2026-03-04"] [data-action="select"]'), 'dragstart', 1.5 * 40);
  fire(find('[data-day="2026-03-05"] [data-hour="1"]'), 'drop', 1.5 * 40);
  assert.equal(calls[1].input.start, '2026-03-04T22:00:00');
});

test('dragenter is taken on a month cell', async (t) => {
  const { find, fire } = await mount(t, { view: 'month', events: [meeting] });
  fire(find('[data-resize]'), 'dragstart', 0);
  assert.equal(fire(find('[data-day="2026-03-05"]'), 'dragenter', 0), false);
});

test('dragging a later day of an all-day event moves it by the days dragged', async (t) => {
  const offsite = { id: 'offsite', title: 'offsite', start: '2026-03-03', end: '2026-03-06', allDay: true, etag: '1' };
  const { find, calls, fire } = await mount(t, { view: 'month', events: [offsite] });
  fire(find('[data-day="2026-03-04"] [data-action="select"]'), 'dragstart', 0);
  fire(find('[data-day="2026-03-05"]'), 'drop', 0);
  assert.equal(calls[1].input.start, '2026-03-04');
});

test('a calendar mounted without a size measures its pinned rows and opens once it has one', async (t) => {
  const layout = { hour: 0, row: 0 };
  const observed = {};
  class Observer {
    constructor(callback) { observed.resize = callback; }
    observe(target) { observed.target = target; }
    disconnect() { observed.stopped = true; }
  }
  const { app, root, find } = await mount(t, { events: [meeting], layout, observer: Observer });
  const grid = () => find('.jini-calendar__grid');
  assert.equal(observed.target, root);
  assert.equal(grid().style.getPropertyValue('--jini-calendar-head'), '0px');
  Object.assign(layout, { hour: 40, row: 20 });
  observed.resize();
  assert.equal(grid().style.getPropertyValue('--jini-calendar-head'), '20px');
  assert.equal(grid().scrollTop, (9 + 40 / 60) * 40);
  grid().scrollTop = 100;
  observed.resize();
  assert.equal(grid().scrollTop, 100);
  app.destroy();
  assert.equal(observed.stopped, true);
});

test('times are chosen, stretched and moved in half hours by pointer and keyboard', async (t) => {
  const { find, calls, window } = await mount(t, { events: [meeting] });
  const column = (day) => find(`[data-day="${day}"] .jini-calendar__timed`);
  const pointer = (target, type, hours) => target.dispatchEvent(new window.MouseEvent(type,
    { bubbles: true, cancelable: true, button: 0, buttons: 1, clientY: hours * 40 }));
  const key = (target, name, extra) => target.dispatchEvent(new window.KeyboardEvent('keydown',
    { key: name, bubbles: true, cancelable: true, ...extra }));
  const times = () => ['start', 'end'].map((name) => find(`form [name="${name}"]`).value);
  const cancel = () => find('form [data-action="cancel"]').click();

  pointer(column('2026-03-04').querySelector('[data-hour="14"]'), 'pointerdown', 14.6);
  pointer(column('2026-03-04').querySelector('[data-hour="14"]'), 'pointerup', 14.6);
  assert.deepEqual(times(), ['2026-03-04T14:30', '2026-03-04T15:00']);
  cancel();
  pointer(column('2026-03-04').querySelector('[data-hour="16"]'), 'pointerdown', 16.1);
  pointer(column('2026-03-04').querySelector('[data-hour="14"]'), 'pointerup', 14.1);
  assert.deepEqual(times(), ['2026-03-04T14:00', '2026-03-04T16:30']);
  cancel();
  key(column('2026-03-05'), 'ArrowDown');
  key(column('2026-03-05'), 'ArrowDown', { shiftKey: true });
  assert.ok(column('2026-03-05').querySelector('.jini-calendar__draft'));
  key(column('2026-03-05'), 'Enter');
  assert.deepEqual(times(), ['2026-03-05T09:00', '2026-03-05T10:00']);
  cancel();
  key(find('[data-action="select"]'), 'ArrowDown', { altKey: true, shiftKey: true });
  assert.equal(calls.at(-1).input.end, '2026-03-03T12:30:00');
});
