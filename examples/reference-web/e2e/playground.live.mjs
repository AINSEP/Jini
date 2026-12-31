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

test('task list, completion and unfinished text survive reload', async t => {
  const { page, handle } = await open(t, 'agent-lab');
  await handle('new-item-input').fill('Order envelopes');
  await handle('new-item-input').press('Enter');
  await page.getByRole('checkbox', { name: 'Order envelopes' }).check();
  await handle('new-item-input').fill('Still typing');
  await page.reload();
  assert.equal(await handle('new-item-input').inputValue(), 'Still typing');
  assert.equal(await page.getByRole('checkbox', { name: 'Order envelopes' }).isChecked(), true);
});

test('signup draft and last submission survive separately without protected values', async t => {
  const { page, handle } = await open(t, 'agent-lab');
  await handle('link-signup-form').click();
  await handle('signup-name-input').fill('Example');
  await handle('signup-email-input').fill('example@example.invalid');
  await handle('signup-role-select').selectOption('designer');
  await handle('signup-team-size-input').fill('12');
  await handle('signup-notes-textarea').fill('First submission');
  await handle('signup-newsletter-checkbox').check();
  await handle('signup-password-input').fill('discard-this');
  await handle('signup-submit-button').click();
  await handle('summary-back-button').click();
  await handle('lab-nav-signup-form').click();
  await handle('signup-notes-textarea').fill('Different draft');
  await page.reload();
  await handle('lab-nav-signup-form').click();
  assert.equal(await handle('signup-notes-textarea').inputValue(), 'Different draft');
  assert.equal(await handle('signup-password-input').inputValue(), '');
  await handle('lab-nav-submission').click();
  assert.match(await handle('summary-list').innerText(), /First submission/);
});

test('receipt remains available after opening another claim and reloading', async t => {
  const { page, handle } = await open(t, 'agent-lab');
  await handle('link-expense-queue').click();
  await handle('claim-atlas-hardware-review-button').click();
  await handle('expense-category-select').selectOption('equipment');
  await handle('expense-justification-textarea').fill('Replacement work equipment');
  await handle('expense-submit-button').click();
  await handle('receipt-back-button').click();
  await handle('claim-blue-line-taxis-review-button').click();
  await page.reload();
  await handle('lab-nav-expense-form').click();
  assert.equal(await handle('expense-vendor-input').inputValue(), 'Blue Line Taxis');
  await handle('lab-nav-expense-receipt').click();
  assert.match(await handle('receipt-list').innerText(), /Atlas Hardware/);
});

test('a disabled claim submission explains the threshold while editing', async t => {
  const { handle } = await open(t, 'agent-lab');
  await handle('link-expense-queue').click();
  await handle('claim-atlas-hardware-review-button').click();
  await handle('expense-category-select').selectOption('equipment');
  await handle('expense-justification-textarea').fill('Too short');
  assert.equal(await handle('expense-submit-button').isDisabled(), true);
  assert.match(await handle('expense-errors').innerText(), /at least 20 characters/);
  await handle('expense-justification-textarea').fill('Replacement work equipment');
  assert.equal(await handle('expense-errors').innerText(), '');
  assert.equal(await handle('expense-submit-button').isEnabled(), true);
});

test('project chat drafts are independent and survive remounts and reload', async t => {
  const { page } = await open(t);
  const composer = page.getByRole('textbox', { name: /Ask Jini/ });
  await composer.fill('one two');
  await page.getByRole('button', { name: /Bug Hunt/ }).click();
  assert.equal(await composer.inputValue(), '');
  await composer.fill('other project');
  await page.getByRole('button', { name: /Starter Site/ }).click();
  assert.equal(await composer.inputValue(), 'one two');
  await page.reload();
  assert.equal(await composer.inputValue(), 'one two');
  await page.getByRole('button', { name: /Bug Hunt/ }).click();
  assert.equal(await composer.inputValue(), 'other project');
});

for (const route of ['agent-lab', 'webmcp-lab', 'mcpui-lab']) {
  test(route + ' restores its own chat draft', async t => {
    const { page } = await open(t, route);
    const toggle = page.getByRole('button', { name: /^Show .*chat$/ });
    await toggle.click();
    const composer = page.getByRole('textbox', { name: /^Ask/ });
    await composer.fill('Draft for ' + route);
    await page.getByRole('button', { name: /^Hide .*chat$/ }).click();
    await toggle.click();
    assert.equal(await composer.inputValue(), 'Draft for ' + route);
    await page.reload();
    await toggle.click();
    assert.equal(await composer.inputValue(), 'Draft for ' + route);
  });
}

test('model, reasoning and working directory survive reload', async t => {
  const { page } = await open(t);
  const button = name => page.getByRole('button', { name });
  await button(/^Model:/).click();
  await page.getByRole('menuitemradio', { name: 'GPT 5.4', exact: true }).click();
  await button(/^Reasoning:/).click();
  await page.getByRole('menuitemradio', { name: 'High', exact: true }).click();
  await button(/^Working directory:/).click();
  await page.getByRole('textbox', { name: 'Working directory path' }).fill('examples/sample-projects/bug-hunt');
  await button(/^Set$/).click();
  const labels = () => page.getByRole('button', { name: /^(Model|Reasoning|Working directory):/ })
    .evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')));
  const before = await labels();
  assert.equal(before.length, 3);
  await page.reload();
  await button(/^Model:/).waitFor();
  assert.deepEqual(await labels(), before);
});

for (const route of ['agent-lab', 'webmcp-lab', 'mcpui-lab']) {
  test(route + ' remembers the chosen agent', async t => {
    const { page } = await open(t, route);
    const choose = page.getByRole('button', { name: 'Choose agent' });
    const show = page.getByRole('button', { name: /^Show .*chat$/ });
    const codex = page.getByRole('radio', { name: /Codex CLI/ });
    await show.click();
    await choose.click();
    await codex.click();
    await page.keyboard.press('Escape');
    await page.reload();
    await show.click();
    await page.locator('textarea:enabled').waitFor();
    await choose.click();
    assert.equal(await codex.isChecked(), true);
  });
}

for (const mode of ['ready', 'denied', 'stuck']) {
  test('Space typing and voice hold with a ' + mode + ' microphone', async t => {
    const page = await browser.newPage({ permissions: ['microphone'] });
    t.after(() => page.close());
    await page.goto('http://127.0.0.1:4173/e2e/voice-composer.html?mode=' + mode);
    const input = page.locator('textarea:enabled');
    await page.getByRole('button', { name: 'Hold to talk' }).waitFor({ timeout: 12000 });
    await input.fill('two');
    await input.press('Space');
    await page.keyboard.type('words');
    assert.equal(await input.inputValue(), 'two words');
    await page.keyboard.down('Space');
    if (mode === 'ready') await page.waitForTimeout(650);
    else {
      const message = mode === 'denied' ? /access was denied/i : /did not open/i;
      await page.getByText(message).first().waitFor({ timeout: 4000 });
    }
    await page.keyboard.up('Space');
    await page.waitForFunction(expected => document.querySelector('textarea').value === expected,
      mode === 'ready' ? 'two words dictated words' : 'two words', { timeout: 3000 });
  });
}

test('preview keeps both lists, checkbox edits and unfinished text through navigation and reload', async t => {
  const { page } = await open(t);
  const frame = page.frameLocator('iframe[title="Starter Site live preview"]');
  const input = frame.getByRole('textbox');
  await input.fill('Reorder paper');
  await input.press('Enter');
  await frame.getByRole('checkbox', { name: 'Reorder paper' }).check();
  await frame.getByRole('checkbox').first().uncheck();
  await input.fill('Still editing');
  await frame.getByRole('link').click();
  await frame.locator('#note-title').fill('Meeting notes');
  await input.press('Enter');
  await frame.getByRole('link').click();
  await frame.locator('#task').waitFor();
  await page.reload();
  await frame.getByRole('checkbox', { name: 'Reorder paper' }).waitFor({ timeout: 4000 });
  assert.equal(await frame.getByRole('checkbox', { name: 'Reorder paper' }).isChecked(), true);
  assert.equal(await frame.getByRole('checkbox').first().isChecked(), false);
  assert.equal(await input.inputValue(), 'Still editing');
  await frame.getByRole('link').click();
  await frame.getByText('Meeting notes').waitFor({ timeout: 4000 });
});

test('the relay acknowledges a burst of keyboard activations in order', async t => {
  const { page } = await open(t, 'a2ui-lab');
  const hello = page.getByRole('button', { name: 'Say hello' });
  const replies = [];
  page.on('response', response => {
    if (response.url().endsWith('/a2ui-action')) replies.push(response.status());
  });
  await hello.focus();
  for (let n = 0; n < 5; n++) await page.keyboard.press('Enter');
  await page.getByText('Hello! This is click #5').first().waitFor({ timeout: 4000 });
  assert.equal(replies.length, 5);
  assert.ok(replies.every(status => status >= 200 && status < 300));
});

test('a staged upload remains attached to its draft after reload', async t => {
  const { page } = await open(t);
  await page.getByRole('textbox', { name: /Ask Jini/ }).fill('Review this file');
  const picker = page.waitForEvent('filechooser');
  await page.locator('button[aria-label="Attach files"]').first().click();
  await (await picker).setFiles({ name: 'proof.txt', mimeType: 'text/plain', buffer: Buffer.from('Example text') });
  const remove = page.getByRole('button', { name: 'Remove proof.txt' });
  await remove.waitFor();
  await page.reload();
  await page.locator('textarea:enabled').waitFor();
  await remove.waitFor({ timeout: 4000 });
  await remove.click();
  assert.equal(await remove.count(), 0);
});
