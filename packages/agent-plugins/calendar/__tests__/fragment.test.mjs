import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { renderCalendarFragment } from '../ui/fragment.mjs';
import { localeWeekStart, visibleRange } from '../ui/pickers.mjs';

const read = (path) => readFile(new URL('../' + path, import.meta.url), 'utf8');
const today = '2026-03-08';
const timeZone = 'America/Los_Angeles';

test('fragment names the text assets required by its inert, namespaced mount', async () => {
  const route = {
    html: 'ui/calendar.html',
    assets: ['lib/host-event-link.mjs', 'ui/calendar.css', 'ui/calendar.mjs', 'ui/fragment.mjs', 'ui/copy.mjs',
      'ui/actions.mjs', 'ui/drag.mjs', 'ui/pickers.mjs', 'ui/timeline.mjs'],
  };
  assert.ok((await read('README.md')).includes(route.html));
  const html = await read(route.html);
  assert.doesNotMatch(
    html,
    /<(script|style|iframe|object|embed|link|meta)|\son\w+\s*=|javascript:|\sstyle=/i
  );
  const root = JSDOM.fragment(html).querySelector('.jini-calendar');
  assert.deepEqual(root.dataset.assets.split(' '), route.assets);
  assert.ok(route.assets.includes('ui/calendar.css'));
  assert.ok(route.assets.includes('ui/calendar.mjs'));
  for (const asset of route.assets) {
    const source = await read(asset);
    assert.doesNotMatch(source, /\0|\uFFFD/);
    if (asset.endsWith('.css')) {
      assert.doesNotMatch(source, /--(?!jini-)/);
      assert.doesNotMatch(source, /--(?!jini-calendar-)[\w-]+\s*:/);
    } else {
      assert.doesNotMatch(source, /\son\w+\s*=/i);
      for (const [, file] of source.matchAll(/from '\.\/(.+?)'/g)) {
        assert.ok(route.assets.includes('ui/' + file));
      }
    }
  }
});

test('nonempty fragment escapes all event fields and marks the selected event', () => {
  const hostile = '"><img onerror=alert(1)></textarea><script>alert(1)</script>';
  const event = {
    id: 'a',
    title: hostile,
    location: hostile,
    notes: hostile,
    start: today,
    end: '2026-03-09',
    allDay: true,
  };
  for (const mode of ['details', 'edit']) {
    const html = renderCalendarFragment({ today, timeZone, events: [event], selected: 'a', mode });
    assert.doesNotMatch(html, /<(script|style|img)|\son\w+\s*=|javascript:|\sstyle=/i);
    const fragment = JSDOM.fragment(html);
    assert.equal(fragment.querySelector('[aria-pressed="true"]').textContent.trim(), 'All day ' + hostile);
    assert.equal(fragment.querySelectorAll('.jini-calendar__event').length, 1);
    if (mode === 'edit') {
      for (const field of ['title', 'location', 'notes']) {
        assert.equal(fragment.querySelector(`[name="${field}"]`).value, hostile);
      }
    } else {
      for (const selector of ['h3', 'strong', '.jini-calendar__notes']) {
        assert.equal(fragment.querySelector('aside ' + selector).textContent, hostile);
      }
    }
    assert.equal(fragment.querySelector('[id]'), null);
    for (const element of fragment.querySelectorAll('[class]')) {
      for (const name of element.classList) assert.match(name, /^jini-calendar__/);
    }
  }
});

test('empty week contains a single today marker and seven local days', () => {
  const fragment = JSDOM.fragment(renderCalendarFragment({ today, timeZone, view: 'week' }));
  assert.equal(fragment.querySelectorAll('[data-view="week"] [data-day]').length, 7);
  const marked = fragment.querySelectorAll('[data-today="true"]');
  assert.equal(marked.length, 1);
  assert.equal(marked[0].dataset.day, today);
  assert.equal(fragment.querySelector('[role="status"]').textContent, 'No events in this range.');
});

test('day boundaries follow clock changes, and a month grid includes full weeks', () => {
  for (const [date, hours] of [
    [today, 23],
    ['2026-11-01', 25],
  ]) {
    const { range } = visibleRange({ date, timeZone, view: 'day' });
    assert.equal(Date.parse(range.end) - Date.parse(range.start), hours * 3_600_000);
    assert.equal(range.timeZone, timeZone);
  }
  const { days } = visibleRange({ date: today, timeZone, view: 'month', weekStart: 1 });
  assert.equal(days[0], '2026-02-23');
  assert.equal(days.at(-1), '2026-04-05');
});

import { readAgentPluginHtmlFragment, readAgentPluginAsset } from '@jini-ai/agent-plugins/html-fragment';
import { PLUGIN_UI_LAYER_ORDER, scopePluginCss } from '@jini-ai/agent-plugins/plugin-ui';
import { installedCalendar } from './calendar-harness.mjs';

test('trusted lifecycle verdict serves only declared script and CSS URLs', async (t) => {
  const { lifecycle, workspaceId } = await installedCalendar(t);
  const query = { workspaceId, filename: 'plugin.json', contribution: 'pages', requireActive: true };
  const [{ trusted: plugin }] = await lifecycle.findTrustedPluginPackages(query);
  const entryPath = 'ui/calendar.html';
  const { html, assets } = await readAgentPluginHtmlFragment({ plugin, entryPath });
  assert.equal(html, `<div data-jini-plugin="${plugin.pluginId}">${await read(entryPath)}</div>`);
  assert.equal(assets.length, 9);
  assert.ok(assets.includes('lib/host-event-link.js'));
  for (const assetPath of assets) {
    const { body, contentType, headers } = await readAgentPluginAsset({ plugin, assetPath });
    assert.equal(headers['X-Content-Type-Options'], 'nosniff');
    assert.equal(headers['Cache-Control'], 'no-store');
    assert.equal(
      contentType,
      assetPath.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/css; charset=utf-8'
    );
    const text = new TextDecoder().decode(body);
    assert.ok(text.length);
    if (assetPath.endsWith('.css')) assert.ok(text.startsWith(`${PLUGIN_UI_LAYER_ORDER}\n@layer jini-plugin {\n`));
    assert.doesNotMatch(text, /from ['"][^'"]*\.mjs/);
  }
  for (const assetPath of ['ui/calendar.mjs', '../secret.js', 'lib/store.js', 'plugin.json']) {
    await assert.rejects(readAgentPluginAsset({ plugin, assetPath }), { message: 'Plugin page refused' });
  }
  const [{ trusted: dataOnly }] = await lifecycle.findTrustedPluginPackages({
    ...query,
    requireActive: false,
  });
  await assert.rejects(readAgentPluginHtmlFragment({ plugin: dataOnly, entryPath }));
  await assert.rejects(readAgentPluginHtmlFragment({ plugin, entryPath, maxBytes: 1 }));
});

test('inert fragment grammar rejects active markup, escapes, excess bytes and native errors', async () => {
  const entryPath = 'ui/test.html';
  const forbidden = ['script', 'style', 'iframe', 'object', 'embed', 'link', 'meta', 'svg'].map(
    (tag) => '<' + tag + '>'
  );
  for (const html of [
    ...forbidden,
    '<div onclick="x"></div>',
    '<div ONERROR=x></div>',
    '<section style="color:red"></section>',
    '<div data-x="javascript:alert(1)"></div>',
    '<div data-assets="../x.js"></div>',
    '<div data-assets="x.json"></div>',
    'é'.repeat(131073),
  ]) {
    await assert.rejects(
      readAgentPluginHtmlFragment({ plugin: { pluginId: 'calendar', readPageText: async () => html }, entryPath }),
      { message: 'Plugin page refused' }
    );
  }
  const plugin = {
    pluginId: 'calendar',
    async readPageText() {
      throw new Error('/sensitive/path');
    },
  };
  await assert.rejects(readAgentPluginHtmlFragment({ plugin, entryPath }), {
    message: 'Plugin page refused',
  });
});

test('list groups events by local day in the selected civil month', () => {
  const { days, range } = visibleRange({ date: today, timeZone, view: 'list' });
  assert.equal(days[0], '2026-03-01');
  assert.equal(days.length, 31);
  assert.equal(range.end, '2026-04-01T07:00:00.000Z');
  const events = ['A', 'B'].map(title => ({ id: title, title, allDay: true, start: today, end: '2026-03-09' }));
  const root = JSDOM.fragment(renderCalendarFragment({ today, timeZone, view: 'list', events }));
  assert.equal(root.querySelector('select').value, 'list');
  assert.equal(root.querySelectorAll('ul.jini-calendar__list > li').length, 1);
  assert.equal(root.querySelectorAll('li[data-day="2026-03-08"] .jini-calendar__event').length, 2);
});

test('host event background overrides normal and selected calendar rules', async () => {
  const css = await read('ui/calendar.css');
  // This DOM implementation cannot parse container queries or rank specificity across stylesheets.
  // It cannot rank cascade layers or apply @scope either, so the override is checked through the
  // structure a browser ranks: every calendar rule is served inside @layer jini-plugin, which the
  // order statement puts below the host-match, overrides and custom layers and below unlayered CSS.
  // A host's .jini-calendar .jini-calendar__event { background } in any of those therefore wins
  // over both the normal and the aria-pressed event rule, whatever their specificity.
  const served = scopePluginCss({ css, pluginId: 'calendar' }, { source: 'ui/calendar.css' });
  assert.equal(PLUGIN_UI_LAYER_ORDER, '@layer host-base, jini-plugin, host-match, overrides, custom;');
  assert.ok(served.startsWith(`${PLUGIN_UI_LAYER_ORDER}\n@layer jini-plugin {\n@scope (`));
  assert.ok(served.endsWith('\n}\n}\n'));
  for (const selector of ['.jini-calendar button.jini-calendar__event {', '.jini-calendar button.jini-calendar__event[aria-pressed="true"]']) {
    assert.ok(served.indexOf(selector) > served.indexOf('@scope ('), selector);
  }
  assert.doesNotMatch(css, /:where\(/);
});

test('every text follows the display language and can be replaced', () => {
  const events = [{ id: 'a', title: 'A', start: '2026-03-08T22:30:00Z', end: '2026-03-08T23:00:00Z', allDay: false }];
  const render = (options) => JSDOM.fragment(renderCalendarFragment({ today, timeZone: 'UTC', view: 'list', events, ...options }));
  const spanish = render({ locale: 'es-ES' });
  assert.equal(spanish.querySelector('[data-action="today"]').textContent, 'Hoy');
  assert.equal(spanish.querySelector('[data-action="prev"]').getAttribute('aria-label'), 'Mes anterior');
  assert.doesNotMatch(spanish.querySelector('li h3').textContent, /2026-03-08/);
  const american = render({ locale: 'en-US', messages: { today: 'Now', legend: (zone) => `Mine (${zone})` } });
  assert.equal(american.querySelector('[data-action="today"]').textContent, 'Now');
  assert.equal(american.querySelector('.jini-calendar__legend').textContent, 'Mine (UTC)');
  assert.match(american.querySelector('li strong').textContent, /^10:30\sPM$/);
});

test('toolbar headings distinguish daily and weekly dates from month and list captions', () => {
  function heading(view, weekStart) {
    const html = renderCalendarFragment({ today, timeZone, view, locale: 'en-US', weekStart });
    return JSDOM.fragment(html).querySelector('h2').textContent;
  }
  assert.equal(heading('day'), 'March 8, 2026');
  assert.equal(heading('month'), 'March 2026');
  assert.equal(heading('list'), 'March 2026');
  assert.match(heading('week'), /^March 8\s*–\s*14, 2026$/);
  assert.match(heading('week', 1), /^March 2\s*–\s*8, 2026$/);
});

test('month cells carry a full weekday name and an aria-hidden narrow one for compact grids', () => {
  const html = renderCalendarFragment({ today, date: today, view: 'month', timeZone, locale: 'en', events: [] });
  const cell = JSDOM.fragment(html).querySelector('.jini-calendar__day > button');
  assert.ok(cell.querySelector('.jini-calendar__dow-long').textContent.length >= 3);
  const narrow = cell.querySelector('.jini-calendar__dow-narrow');
  assert.equal(narrow.textContent.length, 1);
  assert.equal(narrow.getAttribute('aria-hidden'), 'true');
  assert.match(cell.getAttribute('aria-label'), /^Add event on \d{4}-\d{2}-\d{2}$/);
});

test('month grid keeps seven columns until the container is narrower than 24rem', async () => {
  const css = await read('ui/calendar.css');
  assert.match(css, /@container \(max-width: 24rem\)/);
  assert.doesNotMatch(css, /@container \(max-width: 40rem\)[^}]*grid-template-columns: 1fr/);
});

for (const [date, weekStart, first, last, count] of [
  ['2026-03-01', 0, '2026-03-01', '2026-04-04', 35],
  ['2026-03-01', 1, '2026-02-23', '2026-04-05', 42],
  ['2026-08-01', 0, '2026-07-26', '2026-09-05', 42],
  ['2026-08-01', 1, '2026-07-27', '2026-09-06', 42],
  ['2026-08-01', 6, '2026-08-01', '2026-09-04', 35],
]) {
  test(`month grid for ${date} fills whole weeks starting on weekday ${weekStart}`, () => {
    const fragment = JSDOM.fragment(renderCalendarFragment({ today: date, timeZone, weekStart }));
    const cells = fragment.querySelectorAll('.jini-calendar__grid [data-day]');
    assert.equal(cells.length, count);
    assert.equal(cells[0].dataset.day, first);
    assert.equal(cells[cells.length - 1].dataset.day, last);
  });
}

test('Sunday and Monday week ranges span seven local days across daylight saving', () => {
  for (const [weekStart, first, last, start, end] of [
    [0, '2026-03-08', '2026-03-14', '2026-03-08T08:00:00.000Z', '2026-03-15T07:00:00.000Z'],
    [1, '2026-03-02', '2026-03-08', '2026-03-02T08:00:00.000Z', '2026-03-09T07:00:00.000Z'],
  ]) {
    const { days, range } = visibleRange({ date: today, view: 'week', timeZone, weekStart });
    assert.equal(days.length, 7);
    assert.equal(days[0], first);
    assert.equal(days.at(-1), last);
    assert.deepEqual(range, { start, end, timeZone });
  }
});

test('weekday headers follow the first column in the month and week grids', () => {
  for (const view of ['month', 'week']) {
    for (const [weekStart, expected] of [
      [0, ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']],
      [1, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']],
    ]) {
      const html = renderCalendarFragment({ today, timeZone, locale: 'en-US', view, weekStart });
      const weekdays = [...JSDOM.fragment(html).querySelectorAll('.jini-calendar__dow-long')];
      assert.deepEqual(weekdays.slice(0, 7).map(day => day.textContent), expected);
    }
  }
});

for (const view of ['month', 'week']) {
  test(`${view} shares a seven-column template with its weekday row and names its navigation`, async () => {
    const fragment = JSDOM.fragment(renderCalendarFragment({ today, timeZone, locale: 'en-US', view, weekStart: 1 }));
    const grid = fragment.querySelector('.jini-calendar__grid');
    const header = grid.firstElementChild;
    assert.ok(header.matches('.jini-calendar__weekdays'));
    assert.equal(header.children.length, 7);
    const cells = [...grid.querySelectorAll(':scope > [data-day]')];
    assert.ok(cells.length >= 7);
    assert.equal(cells.length % header.children.length, 0);
    for (const [index, cell] of cells.entries()) {
      assert.equal(cell.querySelector('.jini-calendar__dow-long').textContent,
        header.children[index % 7].querySelector('.jini-calendar__dow-long').textContent);
    }
    const css = (await read('ui/calendar.css')).split('@container')[0];
    const { document } = new JSDOM(`<style>${css}</style>`).window;
    const rules = [...document.styleSheets[0].cssRules];
    const styleFor = selector => rules.find(rule => rule.selectorText === selector).style;
    assert.equal(styleFor('.jini-calendar__grid').getPropertyValue('grid-template-columns'), 'repeat(7, minmax(0, 1fr))');
    assert.equal(styleFor('.jini-calendar__weekdays').getPropertyValue('grid-template-columns'), 'subgrid');
    assert.equal(styleFor('.jini-calendar__weekdays').getPropertyValue('grid-column'), '1 / -1');
    const nav = styleFor('.jini-calendar__toolbar button.jini-calendar__nav');
    assert.equal(nav.getPropertyValue('inline-size'), '32px');
    assert.equal(nav.getPropertyValue('block-size'), '');
    const sharedSize = styleFor('.jini-calendar__toolbar :is(button, select)').getPropertyValue('block-size');
    assert.equal(sharedSize, 'calc(2 * var(--jini-space-4, 1rem))');
    assert.equal(nav.getPropertyValue('border'), '0');
    for (const [action, name] of [['prev', `Previous ${view}`], ['next', `Next ${view}`]]) {
      const button = fragment.querySelector(`button[data-action="${action}"]`);
      assert.equal(button.getAttribute('aria-label'), name);
      assert.equal(button.title, name);
    }
  });
}

test('an event chip exposes the full title and keeps its resize handle with the event', () => {
  const title = 'Check "launch" & review the complete campaign schedule';
  const events = [{ id: 'launch', title, allDay: true, start: today, end: '2026-03-09' }];
  const fragment = JSDOM.fragment(renderCalendarFragment({ today, timeZone, events }));
  const chip = fragment.querySelector('.jini-calendar__entry');
  const button = chip.querySelector('button[data-action="select"]');
  assert.equal(button.title, title);
  assert.equal(button.textContent.trim(), 'All day ' + title);
  const handle = chip.querySelector(':scope > [data-resize]');
  assert.equal(handle.dataset.resize, button.dataset.index);
  assert.equal(handle.draggable, true);
});

test('the month grid marks both adjacent months as outside, including today', () => {
  const fragment = JSDOM.fragment(renderCalendarFragment({
    today: '2026-12-01', date: '2026-11-21', timeZone, locale: 'en-GB',
  }));
  const outside = [...fragment.querySelectorAll('[data-outside="true"]')];
  assert.deepEqual(outside.map(cell => cell.dataset.day), [
    '2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30', '2026-10-31',
    '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06',
  ]);
  assert.equal(fragment.querySelector('[data-today="true"]').dataset.outside, 'true');
  const adjacent = fragment.querySelector('[data-day="2026-10-31"] > button');
  assert.equal(adjacent.querySelector('strong').textContent, '31');
  assert.equal(adjacent.title, '31 Oct');
  assert.equal(adjacent.getAttribute('aria-label'), 'Add event on 2026-10-31');
  assert.equal(fragment.querySelector('[data-day="2026-11-21"] strong').textContent, '21');
});

test('week start defaults to the display locale or navigator language', (t) => {
  for (const [locale, first] of [
    ['en-US', '2026-03-08'],
    ['en-GB', '2026-03-02'],
    ['de-DE', '2026-03-02'],
  ]) {
    assert.equal(visibleRange({ date: today, view: 'week', timeZone, locale }).days[0], first);
  }
  t.mock.getter(globalThis, 'navigator', () => ({ language: 'en-GB' }));
  assert.equal(visibleRange({ date: today, view: 'week', timeZone }).days[0], '2026-03-02');
});

function replaceLocale(t, Locale) {
  const descriptor = Object.getOwnPropertyDescriptor(Intl, 'Locale');
  Object.defineProperty(Intl, 'Locale', { ...descriptor, value: Locale });
  t.after(() => Object.defineProperty(Intl, 'Locale', descriptor));
}

test('week start reads the legacy Intl.Locale weekInfo getter', (t) => {
  replaceLocale(t, class extends Intl.Locale {
    getWeekInfo = undefined;
    get weekInfo() { return { firstDay: 6 }; }
  });
  assert.equal(localeWeekStart('en-US'), 6);
});

test('week start falls back to Sunday in the US and Monday elsewhere without Intl week data', (t) => {
  replaceLocale(t, class extends Intl.Locale {
    getWeekInfo = undefined;
    weekInfo = undefined;
  });
  assert.equal(localeWeekStart('en-US'), 0);
  assert.equal(localeWeekStart('es-Latn-US'), 0);
  assert.equal(localeWeekStart('en-GB'), 1);
  assert.equal(localeWeekStart('de-DE'), 1);
  assert.equal(localeWeekStart('en-u-ca-gregory'), 1);
});

test('day and week views place events on an hour axis, month cells fold extras and view names follow the locale', () => {
  const events = [9, 11, 13].map((hour) => ({
    id: String(hour), title: 'Sync', start: `2026-03-08T${hour + 7}:30:00Z`, end: `2026-03-08T${hour + 8}:00:00Z`, allDay: false,
  }));
  const render = (options) => JSDOM.fragment(renderCalendarFragment({ today, timeZone, locale: 'de-DE', events, ...options }));
  const defaults = render({ view: 'week', weekStart: 0, viewLabels: { list: 'Liste' } });
  assert.deepEqual([...defaults.querySelectorAll('option')].map(option => option.textContent), ['Tag', 'Woche', 'Monat', 'Liste']);
  const week = render({ view: 'week', weekStart: 0, viewLabels: { list: 'Liste' },
    translateView: view => ({ week: 'Kalenderwoche', list: 'Terminliste' })[view] });
  assert.equal(week.querySelectorAll('.jini-calendar__axis .jini-calendar__tick').length, 24);
  assert.deepEqual([...week.querySelectorAll('.jini-calendar__entry')].map(({ dataset }) => [dataset.start, dataset.end]),
    [['570', '600'], ['690', '720'], ['810', '840']]);
  assert.deepEqual([...week.querySelectorAll('option')].map(option => option.textContent), ['Tag', 'Kalenderwoche', 'Monat', 'Liste']);
  const month = render({ view: 'month' });
  const cell = month.querySelector('[data-day="2026-03-08"]');
  assert.equal(cell.querySelectorAll('.jini-calendar__event').length, 2);
  assert.equal(cell.querySelector('[data-action="day"]').textContent, '+1 more');
});

test('month and week timed cards include a short wall-clock time for narrow panes', () => {
  const events = [{ id: 'sync', title: 'A long event title', start: '2026-03-08T16:30:00Z',
    end: '2026-03-08T17:00:00Z', allDay: false }];
  for (const view of ['month', 'week']) {
    const fragment = JSDOM.fragment(renderCalendarFragment({ today, timeZone, locale: 'en-US', view, events }));
    const label = fragment.querySelector('.jini-calendar__event :is(.jini-calendar__label, .jini-calendar__chip-label)');
    assert.match(label.querySelector('.jini-calendar__clock').textContent, /^9:30\sAM$/);
    assert.equal(label.querySelector('.jini-calendar__clock-short[hidden]').textContent, '09:30');
    assert.equal(label.querySelector('.jini-calendar__event-title').textContent, events[0].title);
  }
});

test('day controls include a decorative add icon without changing their accessible name', () => {
  const fragment = JSDOM.fragment(renderCalendarFragment({ today, date: today, view: 'month', timeZone, locale: 'en' }));
  const button = fragment.querySelector(`[data-date="${today}"]`);
  const icon = button.querySelector('.jini-calendar__add');
  assert.equal(icon.textContent, '+');
  assert.equal(icon.getAttribute('aria-hidden'), 'true');
  assert.equal(button.getAttribute('aria-label'), `Add event on ${today}`);
});
