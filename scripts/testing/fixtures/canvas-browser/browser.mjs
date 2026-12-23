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
    await page.getByRole('textbox', { name: 'text', exact: true }).fill('Saved component');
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
    const [display, direction, , justify] = await layout('root');
    assert.deepEqual([display, direction, justify], ['flex', 'column', 'center']);
    assert.deepEqual(await layout('row'), ['flex', 'row', 'center', 'space-between']);
    const box = id => page.locator(`[data-a2ui-component-id="${id}"]`).boundingBox();
    const [root, row, left, right, bottom] = await Promise.all(['root', 'row', 'left', 'right', 'bottom'].map(box));
    // Chromium can serialize flex-end as flow-end. Verify the child sits at the right edge, not the CSSOM spelling.
    assert.ok(bottom.x > root.x, 'the Column child neither starts at the left edge nor stretches');
    assert.ok(Math.abs(bottom.x + bottom.width - (root.x + root.width)) < 1, 'the Column child is aligned to the right edge');
    assert.ok(left.x < right.x);
    assert.ok(row.y < bottom.y);
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
