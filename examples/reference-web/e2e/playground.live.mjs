// Run with node --test e2e/playground.live.mjs against the local daemon and dev server.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

const { chromium } = createRequire(import.meta.url)('playwright');
let browser;
before(async () => {
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH, args: ['--mute-audio'] });
});
after(() => browser.close());

async function open(t, route = '') {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.goto('http://127.0.0.1:4173/#/' + route);
  await page.locator('main').first().waitFor();
  const handle = id => page.locator('[data-agent-element="' + id + '"]');
  return { page, handle };
}

test('colliding task titles keep independent checkboxes and agent handles', async t => {
  const { page, handle } = await open(t, 'agent-lab');
  const errors = [];
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  for (const title of ['Pack bags', 'Pack bags!', 'Pack bags']) {
    await handle('new-item-input').fill(title);
    await handle('add-item-button').click();
  }
  const boxes = page.getByRole('checkbox', { name: /Pack bags/ });
  await boxes.first().press('Space');
  assert.deepEqual(await boxes.evaluateAll(nodes => nodes.map(node => node.checked)), [true, false, false]);
  const ids = await handle('item-list').locator('li').evaluateAll(rows => rows.map(row => row.dataset.agentElement));
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(errors, []);
});

for (const kind of ['task', 'note']) {
  test('sandboxed preview adds a ' + kind + ' by click and Enter', async t => {
    const { page } = await open(t);
    const frame = page.frameLocator('iframe[title="Starter Site live preview"]');
    if (kind === 'note') await frame.getByRole('link', { name: /Notes/ }).click();
    const input = frame.getByRole('textbox');
    await input.fill('First entry');
    await frame.getByRole('button').click();
    assert.equal(await input.inputValue(), '');
    await input.fill('Second entry');
    await input.press('Enter');
    assert.equal(await input.inputValue(), '');
    for (const title of ['First entry', 'Second entry']) {
      assert.equal(await frame.getByText(title).count(), 1);
    }
  });
}
