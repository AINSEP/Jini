/** Run with node --test; real-browser checks skip with a reason off a browser host (see ./browser-host.mjs). */
import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { launchChromiumOrSkip } from './browser-host.mjs';

const effortCases = [
  ['high', 'High'],
  ['long', 'Extended reasoning with exhaustive verification and a second independent review'],
];

test('composer actions keep their coordinate hit targets beside the effort selector', async t => {
  const { browser, baseUrl } = await startFixture(t);
  if (!browser) return;
  const page = await browser.newPage({ viewport: { width: 420, height: 900 } });
  for (const [variant, effortText] of effortCases) {
    for (const width of [320, 380]) {
      await t.test(`${variant} effort at ${width}px`, () =>
        testNarrowDockActions(page, baseUrl, variant, effortText, width));
    }
  }
});

test('the microphone and runtime controls stay reachable beside a long host chip', async t => {
  const { browser, baseUrl } = await startFixture(t);
  if (!browser) return;
  const page = await browser.newPage({ viewport: { width: 420, height: 900 } });
  await page.goto(`${baseUrl}e2e/composer-hit-targets.html?effort=long&mic=1`);
  const pane = page.locator('.jini-chat-pane').last();
  const mic = pane.getByRole('button', { name: 'Microphone' });
  const picker = pane.locator('.jini-runtime-picker');
  await mic.waitFor();
  for (const width of [240, 280, 380]) {
    await pane.evaluate((node, width) => { node.style.width = `${width}px`; }, width);
    const [micBox, pickerBox] = await Promise.all([mic.boundingBox(), picker.boundingBox()]);
    const sameRow = micBox.y < pickerBox.y + pickerBox.height && pickerBox.y < micBox.y + micBox.height;
    assert.deepEqual([micBox.width, micBox.height], [28, 28]);
    assert.ok(!sameRow || micBox.x + micBox.width <= pickerBox.x, `${width}px: the picker must clear the microphone`);
    if (width === 380) assert.ok(sameRow, 'controls share a row when they fit');
    const dock = await pane.boundingBox();
    const send = await pane.getByRole('button', { name: 'Send', exact: true }).boundingBox();
    assert.ok(send.x + send.width <= dock.x + dock.width, `${width}px: Send must fit inside the dock`);
    assert.ok(await mic.evaluate(button => {
      const { x, y, width, height } = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    }), `${width}px: the microphone centre must receive pointer events`);
  }
});

async function startFixture(t) {
  const browser = await launchChromiumOrSkip(t);
  if (!browser) return {};
  const server = await createServer({ configFile: false,
    root: fileURLToPath(new URL('..', import.meta.url)),
    resolve: { dedupe: ['react', 'react-dom'] },
    esbuild: { jsx: 'automatic' },
    server: { host: '127.0.0.1', port: 0, fs: { allow: [fileURLToPath(new URL('../../..', import.meta.url))] } },
  });
  t.after(() => server.close());
  await server.listen();
  return { browser, baseUrl: server.resolvedUrls.local[0] };
}

async function testNarrowDockActions(page, baseUrl, variant, effortText, width) {
  await page.goto(`${baseUrl}e2e/composer-hit-targets.html?effort=${variant}`);
  const panes = page.locator('.jini-chat-pane');
  await panes.last().waitFor();
  await panes.evaluateAll((nodes, width) => {
    for (const pane of nodes) pane.style.width = `${width}px`;
  }, width);

  // Pane 0 is idle, pane 1 is running. A running composer with a draft also shows Send (a mid-run
  // follow-up goes to the running agent), so each action is looked up inside its own pane.
  // Check Stop before sending the running pane's draft.
  for (const [index, label, output] of [[0, 'Send', 'sent'], [1, 'Stop run', 'stopped'], [1, 'Send', 'follow-up']]) {
    const pane = panes.nth(index);
    const action = pane.getByRole('button', { name: label, exact: true });
    const effort = pane.getByRole('button', { name: `Reasoning: ${effortText}`, exact: true });
    await assertFooterFits(pane, width);
    await assertEffortLabel(effort, effortText, variant, width);
    await clickAction(page, action, label, output);
    assert.equal(await effort.getAttribute('aria-expanded'), 'false');
  }
}

async function assertFooterFits(pane, width) {
  const footer = pane.locator('.jini-composer-footer');
  const dock = await pane.boundingBox();
  const row = await footer.boundingBox();
  assert.equal(dock.width, width);
  const controls = await footer.locator('button').evaluateAll(buttons => buttons.map(button => ({
    name: button.getAttribute('aria-label') || button.innerText,
    box: button.getBoundingClientRect().toJSON(),
  })));
  let right = Math.max(row.x, dock.x);
  for (const { name, box } of controls) {
    assert.ok(box.width > 0 && box.left >= right, `${width}px: ${name} overlaps its neighbour`);
    right = box.right;
    assert.ok(right <= Math.min(row.x + row.width, dock.x + width), `${width}px: ${name} exceeds footer`);
  }
}

async function assertEffortLabel(effort, effortText, variant, width) {
  const effortLabel = effort.locator('.jini-runtime-dropup-trigger__label');
  assert.equal(await effortLabel.textContent(), effortText);
  const size = await effortLabel.evaluate(el => ({
    clipped: el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight,
    ellipsis: getComputedStyle(el).textOverflow,
  }));
  // High must fit whole. The long host label keeps its full accessible name while truncating visually.
  assert.equal(size.clipped, variant === 'long', `${width}px: unexpected clipping for ${variant} effort label`);
  if (variant === 'long') assert.equal(size.ellipsis, 'ellipsis');
}

async function clickAction(page, action, label, output) {
  const point = await action.evaluate(button => {
    const rect = button.getBoundingClientRect();
    const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
    return { x, y, width: rect.width, height: rect.height, receivesClick: button.contains(document.elementFromPoint(x, y)) };
  });
  assert.deepEqual([point.width, point.height], [28, 28], `${label} must keep its full hit area`);
  assert.equal(point.receivesClick, true, `${label} centre must hit the action`);
  await page.mouse.click(point.x, point.y);
  await page.waitForFunction(id => document.getElementById(id)?.textContent === '1', output);
}
