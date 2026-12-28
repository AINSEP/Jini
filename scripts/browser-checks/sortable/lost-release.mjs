// A mouse drag must end when its release never reaches the page, and an ordinary drop must still drop.
// jsdom has no pointer capture, so these gestures need a real browser. Run after building the
// packages: `node scripts/browser-checks/sortable/lost-release.mjs`; it exits 1 if a case fails.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
// Playwright is a development dependency of the office package; esbuild is one of the root.
const { chromium } = createRequire(join(repo, 'packages/office/package.json'))('playwright');
const { build } = createRequire(join(repo, 'package.json'))('esbuild');

const app = `
import { createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { emptySortableOrder } from './src/features/sortable/index.ts';
import { SortableGroup, SortableGroups, SortableItem } from './src/features/sortable/react/index.ts';

const item = (id) => h(SortableItem, { key: id, id, label: id },
  h('a', { href: '#' + id, style: { display: 'block', height: '40px', width: '200px' } }, id));
window.changes = [];
// No menu buttons, so that the rows keep their places when a drag starts.
createRoot(document.getElementById('app')).render(h(SortableGroups,
  { order: emptySortableOrder(), label: 'Pages', menu: false, onOrderChange: (_order, { command }) => window.changes.push(command.type) },
  h(SortableGroup, { id: 'work', label: 'Work', header: null }, ['inbox', 'tasks', 'notes'].map(item))));
`;

const bundle = await build({
  stdin: { contents: app, resolveDir: join(repo, 'packages/ui'), loader: 'js' },
  bundle: true, write: false, format: 'iife', define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error',
});

const groups = '[role="group"][aria-label="Pages"]';
const dragging = (page) => page.locator(groups).getAttribute('data-dragging');
const changes = (page) => page.evaluate(() => window.changes);
const settle = (page) => page.waitForTimeout(150);

const said = (page) => page.locator('[aria-live="assertive"]').textContent();
const announced = (page, text) => page.locator('[aria-live="assertive"]', { hasText: text }).waitFor({ state: 'attached' });

function expect(what, actual, expected) {
  const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
  if (a !== e) throw new Error(`${what}: expected ${e}, got ${a}`);
}

async function centre(page, name) {
  const box = await page.getByRole('link', { name }).boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Presses the first row and drags it onto the last one, leaving the button held. */
async function dragDown(page) {
  const from = await centre(page, 'inbox');
  const to = await centre(page, 'notes');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await settle(page);
  expect('dragging while held', await dragging(page), 'item');
  return to;
}

/** A mouse move with no button held, without any release before it. */
async function hover(page, { x, y }) {
  const session = await page.context().newCDPSession(page);
  await session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
  await session.detach();
}

/** From now on the page's own listeners never hear a release, as when a native dialog takes it. */
const swallowReleases = (page) => page.evaluate(() => {
  for (const type of ['pointerup', 'mouseup']) window.addEventListener(type, (event) => event.stopImmediatePropagation(), true);
});

async function expectCancelled(page) {
  await settle(page);
  expect('dragging', await dragging(page), null);
  expect('preview', await page.locator('.jini-sortable-overlay [data-part]').count(), 0);
  expect('order changes', await changes(page), []);
}

const cases = {
  'a release the page never sees ends the drag': async (page) => {
    await swallowReleases(page);
    await dragDown(page);
    await page.mouse.up();
    await expectCancelled(page);
  },
  'a move with no button held ends the drag': async (page) => {
    const at = await dragDown(page);
    await hover(page, { x: at.x, y: at.y - 5 });
    await expectCancelled(page);
  },
  'a move with no button held never starts a drag': async (page) => {
    const from = await centre(page, 'inbox');
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await hover(page, { x: from.x, y: from.y + 40 });
    await expectCancelled(page);
  },
  'an ordinary drop still drops': async (page) => {
    await page.evaluate(() => {
      window.events = [];
      for (const type of ['pointerup', 'lostpointercapture']) document.addEventListener(type, () => window.events.push(type), true);
    });
    await dragDown(page);
    await page.mouse.up();
    await settle(page);
    expect('event order', await page.evaluate(() => window.events), ['pointerup', 'lostpointercapture']);
    expect('dragging', await dragging(page), null);
    expect('order changes', await changes(page), ['move-item']);
  },
  'a keyboard drag is unaffected by mouse moves': async (page) => {
    await page.getByRole('link', { name: 'inbox' }).focus();
    await page.keyboard.press('Space');
    await announced(page, 'over inbox');
    await page.mouse.move(400, 400, { steps: 3 });
    expect('dragging', await dragging(page), 'item');
    // dnd-kit ignores an arrow key until it has measured the rows, so press until the row has moved.
    for (let press = 0; press < 5 && !(await said(page)).includes('over tasks'); press += 1) {
      await page.keyboard.press('ArrowDown');
      await settle(page);
    }
    await announced(page, 'over tasks');
    await page.keyboard.press('Space');
    await settle(page);
    expect('order changes', await changes(page), ['move-item']);
  },
  'a touch drag still drops': async (page) => {
    const from = await centre(page, 'inbox');
    const to = await centre(page, 'notes');
    const session = await page.context().newCDPSession(page);
    const touch = (type, touchPoints) => session.send('Input.dispatchTouchEvent', { type, touchPoints });
    await touch('touchStart', [from]);
    await page.waitForTimeout(400);
    for (let step = 1; step <= 8; step += 1) await touch('touchMove', [{ x: from.x, y: from.y + (to.y - from.y) * step / 8 }]);
    await settle(page);
    expect('dragging', await dragging(page), 'item');
    await touch('touchEnd', []);
    await settle(page);
    expect('order changes', await changes(page), ['move-item']);
  },
};

// CHROMIUM_PATH runs the checks in a browser other than the one Playwright downloads.
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
let failed = 0;
for (const [name, body] of Object.entries(cases)) {
  const context = await browser.newContext({ hasTouch: name.includes('touch') });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  try {
    await page.setContent('<!doctype html><body style="margin:0"><div id="app"></div></body>');
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.getByRole('link', { name: 'inbox' }).waitFor();
    await body(page);
    if (errors.length) throw new Error(`page error: ${errors[0]}`);
    console.log(`ok   ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}: ${error.message.split('\n')[0]}`);
  }
  await context.close();
}
await browser.close();
console.log(`${Object.keys(cases).length - failed} of ${Object.keys(cases).length} passed`);
if (failed) process.exitCode = 1;
