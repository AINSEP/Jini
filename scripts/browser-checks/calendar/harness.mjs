// Browser checks for the calendar plugin: what jsdom cannot show (focus, scrolling, real pointer
// gestures). A small local server serves the plugin's own `ui/` files, its own tools write to an
// in-memory store, and each check drives the page in Chromium. Run one with
// `node scripts/browser-checks/calendar/<check>.mjs`; it exits 1 if a case fails.
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const plugin = join(repo, 'packages/agent-plugins/calendar');
// Playwright is a development dependency of the office package; these checks use that copy.
const { chromium } = createRequire(join(repo, 'packages/office/package.json'))('playwright');

const zone = 'America/New_York';
/** The day the calendar opens on, a Thursday. The clock stands at 10:00 the day before. */
export const day = '2026-12-24';
const now = new Date('2026-12-23T15:00:00Z');

const { createCalendarStore } = await import(join(plugin, 'lib/store.mjs'));
const tool = async (file) => (await import(join(plugin, `tools/${file}.mjs`))).default;
const tools = {
  calendar_list_events: await tool('list-events'),
  calendar_get_event: await tool('get-event'),
  calendar_create_event: await tool('create-event'),
  calendar_update_event: await tool('update-event'),
  calendar_delete_event: await tool('delete-event'),
};
const reads = ['calendar_list_events', 'calendar_get_event'];

// A wall-clock time of the test zone as an instant; in December New York is five hours behind UTC.
const instant = (wall) => wall.length === 10 ? wall : new Date(`${wall}:00-05:00`).toISOString();

/** An event's start or end as `HH:MM` in the test zone. */
export const clockOf = (value) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: zone, timeStyle: 'short' }).format(new Date(value));

// The room below the calendar lets a check scroll the page well past it, as on a long host page.
const html = `<!doctype html><html lang="en" data-color-scheme="light"><meta charset="utf-8">
<title>Calendar check</title>
<link rel="stylesheet" href="/theme/plugin-layers.css"><link rel="stylesheet" href="/theme/variables.css">
<link rel="stylesheet" href="/calendar.css"><link rel="stylesheet" href="/host.css">
<header>Host page header</header><main data-jini-plugin="calendar"></main><footer></footer>
<script type="module" src="/boot.mjs"></script></html>`;
const hostCss = `@layer host-base {
  body { margin: 0; background: var(--jini-bg); color: var(--jini-text); font-family: system-ui; }
  header { padding: 12px 16px; }
  footer { block-size: 1500px; }
}`;
const boot = `import { mountCalendar } from '/ui/calendar.mjs';
const root = document.createElement('section');
root.className = 'jini-calendar';
document.querySelector('main').append(root);
const { view, date } = Object.fromEntries(new URLSearchParams(location.search));
const invoke = (name, input) => window.hostInvoke(name, input);
await mountCalendar({ root, invoke }, { timeZone: '${zone}', locale: 'en-US', view, date }).ready;
document.documentElement.dataset.ready = '';`;

async function content(path) {
  if (path === '/') return ['text/html', html];
  if (path === '/boot.mjs') return ['text/javascript', boot];
  if (path === '/host.css') return ['text/css', hostCss];
  if (path === '/calendar.css') {
    const css = await readFile(join(plugin, 'ui/calendar.css'), 'utf8');
    return ['text/css', `@layer jini-plugin { @scope ([data-jini-plugin]) { ${css} } }`];
  }
  if (path.startsWith('/theme/')) return ['text/css', await readFile(join(repo, 'packages/ui/src/styles', basename(path)))];
  if (path.startsWith('/ui/')) return ['text/javascript', await readFile(join(plugin, 'ui', basename(path)))];
  // Declared in the fragment's data-assets; the page module imports it from beside `ui/`.
  if (path === '/lib/host-event-link.mjs') return ['text/javascript', await readFile(join(plugin, 'lib/host-event-link.mjs'))];
}

async function serve() {
  const policy = "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:";
  const server = createServer(async (request, response) => {
    const found = await content(new URL(request.url, 'http://local').pathname).catch(() => undefined);
    if (!found) return response.writeHead(404).end();
    response.writeHead(200, { 'content-type': found[0], 'content-security-policy': policy }).end(found[1]);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

async function seed(events) {
  const store = createCalendarStore({});
  const create = tools.calendar_create_event.withWorkspace({ store, timeZone: zone });
  for (const { start, end, ...rest } of events) {
    const allDay = start.length === 10 ? { allDay: true } : {};
    const result = await create.invoke({ input: { ...rest, ...allDay, start: instant(start), end: instant(end) } });
    if (result.error) throw new Error(`could not create ${rest.title}: ${result.error}`);
  }
  return store;
}

// `delay` holds every write back that many milliseconds, so that a save can be watched in flight.
async function open(browser, base, { events = [], view = 'week', date = day, width = 1280, height = 1000, delay = 0 }) {
  const store = await seed(events);
  const context = await browser.newContext({ viewport: { width, height }, timezoneId: zone, locale: 'en-US' });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => {
    if (message.type() === 'error' && !/favicon|404/.test(message.text())) errors.push(message.text());
  });
  const writes = [];
  await page.exposeFunction('hostInvoke', async (name, input) => {
    const write = !reads.includes(name);
    if (write && delay) await new Promise((done) => setTimeout(done, delay));
    const result = await tools[name].withWorkspace({ store, timeZone: zone }).invoke({ input });
    if (write) writes.push({ name, error: result.error });
    return result;
  });
  await page.clock.setFixedTime(now);
  await page.goto(`${base}/?${new URLSearchParams({ view, date })}`);
  await page.waitForSelector('html[data-ready]');
  const find = async (title) => {
    const all = await store.listByRange({ start: '2026-12-01T00:00:00Z', end: '2027-01-15T00:00:00Z', timeZone: zone });
    return all.find((event) => event.title === title);
  };
  return { page, writes, errors, find, close: () => context.close() };
}

/** The card of an event on one day. */
export const card = (page, title, on = day) => page.locator(`[data-day="${on}"] button[title^="${title}"]`).first();
/** The "add an event" button that carries a day's date. */
export const dateButton = (page, on = day) => page.locator(`[data-day="${on}"] > button[data-action="new"]`);
export const panelButton = (page, action) => page.locator(`.jini-calendar__panel [data-action="${action}"]`);
export const statusOf = (page) => page.locator('[role="status"]').textContent();

/** Where the focus is, in words. `nothing` is what a person sees as a lost focus. */
export const focused = (page) => page.evaluate(() => {
  const element = document.activeElement;
  if (!element || element === document.body) return 'nothing';
  const { action } = element.dataset;
  const on = element.closest('[data-day]')?.dataset.day;
  if (element.closest('.jini-calendar__panel')) return `panel ${element.name || action || element.tagName.toLowerCase()}`;
  if (action === 'select') return `card ${element.title.split(',')[0]}`;
  if (action === 'new' && on) return `date ${on}`;
  if (element.matches('select')) return 'view list';
  if (element.matches('.jini-calendar__timed')) return `hours ${on}`;
  return action ?? element.tagName.toLowerCase();
});

export function expect(what, actual, expected) {
  if (actual !== expected) throw new Error(`${what}: expected ${expected}, got ${actual}`);
}

async function attempt(browser, base, [name, body]) {
  const opened = [];
  try {
    await body(async (options) => {
      const calendar = await open(browser, base, options);
      opened.push(calendar);
      return calendar;
    });
    const error = opened.flatMap((calendar) => calendar.errors)[0];
    if (error) throw new Error(`page error: ${error}`);
    console.log(`ok   ${name}`);
    return true;
  } catch (error) {
    console.log(`FAIL ${name}: ${error.message.split('\n')[0]}`);
    return false;
  } finally {
    await Promise.all(opened.map((calendar) => calendar.close()));
  }
}

/** Runs `{ name: async (open) => {} }`, four at a time, and sets the exit code if any case fails. */
export async function run(cases) {
  const server = await serve();
  const browser = await chromium.launch();
  const queue = Object.entries(cases);
  const total = queue.length;
  let passed = 0;
  async function worker() {
    for (let next = queue.shift(); next; next = queue.shift()) {
      if (await attempt(browser, server.base, next)) passed += 1;
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  await browser.close();
  server.close();
  console.log(`${passed} of ${total} passed`);
  if (passed !== total) process.exitCode = 1;
}
