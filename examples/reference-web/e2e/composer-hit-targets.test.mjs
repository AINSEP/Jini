/** Run with node --test; real-browser checks skip with a reason off a browser host (see ./browser-host.mjs). */
import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { launchChromiumOrSkip } from './browser-host.mjs';

test('Send and Stop receive real coordinate clicks beside the effort selector in narrow docks', async t => {
  const browser = await launchChromiumOrSkip(t);
  if (!browser) return;
  const server = await createServer({ configFile: false,
    root: fileURLToPath(new URL('..', import.meta.url)),
    resolve: { dedupe: ['react', 'react-dom'] },
    esbuild: { jsx: 'automatic' },
    server: { host: '127.0.0.1', port: 0, fs: { allow: [fileURLToPath(new URL('../../..', import.meta.url))] } },
  });
  t.after(() => server.close());
  await server.listen();
  const page = await browser.newPage({ viewport: { width: 420, height: 900 } });
  for (const width of [320, 380]) {
    await page.goto(`${server.resolvedUrls.local[0]}e2e/composer-hit-targets.html`);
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
      const effort = pane.getByRole('button', { name: 'Reasoning: High', exact: true });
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
      const effortLabel = effort.locator('.jini-runtime-dropup-trigger__label');
      assert.ok(await effortLabel.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight),
        `${width}px: effort label must be fully visible`);
      const point = await action.evaluate(button => {
        const rect = button.getBoundingClientRect();
        const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
        return { x, y, width: rect.width, height: rect.height, receivesClick: button.contains(document.elementFromPoint(x, y)) };
      });
      assert.deepEqual([point.width, point.height], [28, 28], `${label} must keep its full hit area`);
      assert.equal(point.receivesClick, true, `${label} centre must hit the action`);
      await page.mouse.click(point.x, point.y);
      await page.waitForFunction(id => document.getElementById(id)?.textContent === '1', output);
      assert.equal(await effort.getAttribute('aria-expanded'), 'false');
    }
  }
});
