/** Run with node --test; real-browser checks skip with a reason off a browser host (see ./browser-host.mjs). */
import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { launchChromiumOrSkip } from './browser-host.mjs';

test('Send and Stop receive real coordinate clicks beside the effort selector at 320px dock width', async t => {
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
  const page = await browser.newPage({ viewport: { width: 360, height: 900 } });
  await page.goto(`${server.resolvedUrls.local[0]}e2e/composer-hit-targets.html`);
  // Pane 0 is idle, pane 1 is running. A running composer with a draft also shows Send (a mid-run
  // follow-up goes to the running agent), so each action is looked up inside its own pane.
  for (const [label, output, pane] of [['Send', 'sent', 0], ['Stop run', 'stopped', 1]]) {
    const action = page.locator('.jini-chat-pane').nth(pane).getByRole('button', { name: label, exact: true });
    await action.waitFor({ state: 'visible' });
    const point = await action.evaluate(button => {
      const rect = button.getBoundingClientRect();
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      return { x, y, receivesClick: button.contains(document.elementFromPoint(x, y)) };
    });
    assert.equal(point.receivesClick, true, `${label} centre must hit the action, not an overlapping control`);
    await page.mouse.click(point.x, point.y);
    await page.waitForFunction(id => document.getElementById(id)?.textContent === '1', output);
    assert.equal(await page.getByRole('button', { name: 'Reasoning: Default', exact: true }).first().getAttribute('aria-expanded'), 'false');
  }
});
