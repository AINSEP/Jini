import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const executablePath = process.env.JINI_CHROMIUM_PATH ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined);
const server = await createServer({
  configFile: false, server: { host: '127.0.0.1', port: 0, watch: null }, logLevel: 'error',
});
await server.listen();
try {
  const browser = await chromium.launch({ executablePath });
  try {
    const page = await browser.newPage();
    await page.goto(server.resolvedUrls.local[0]);
    await page.getByRole('textbox', { name: 'Page title' }).fill('Edited in Chromium');
    await page.getByRole('button', { name: 'Add component' }).click();
    await page.getByRole('button', { name: 'Component settings' }).click();
    await page.getByLabel('Properties JSON').fill('{"text":"Saved component"}');
    await page.getByRole('button', { name: 'Apply settings' }).click();
    await page.getByRole('button', { name: 'Save page' }).click();
    const output = page.getByTestId('saved');
    await output.filter({ hasText: 'Edited in Chromium' }).waitFor();
    const write = JSON.parse(await output.textContent());
    assert.equal(write.pageId, 'example');
    assert.equal(write.expectedRevision, 'r1');
    assert.equal(write.document.title, 'Edited in Chromium');
    assert.deepEqual(write.document.nodes.at(-1), { id: 'added', component: 'Text', props: { text: 'Saved component' } });
    assert.deepEqual(write.document.nodes[0].children, ['row', 'bottom', 'added']);

    async function layout(id) {
      return page.locator(`[data-a2ui-component-id="${id}"]`).evaluate(element => {
        const style = getComputedStyle(element);
        return [style.display, style.flexDirection, style.alignItems, style.justifyContent];
      });
    }
    assert.deepEqual(await layout('root'), ['flex', 'column', 'flex-end', 'center']);
    assert.deepEqual(await layout('row'), ['flex', 'row', 'center', 'space-between']);
    const box = id => page.locator(`[data-a2ui-component-id="${id}"]`).boundingBox();
    assert.ok((await box('left')).x < (await box('right')).x);
    assert.ok((await box('row')).y < (await box('bottom')).y);
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
