import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { launchChromiumOrSkip } from './browser-host.mjs';

test('a delegated title shows one tooltip and keeps the control named across hover and tab focus', async t => {
  const browser = await launchChromiumOrSkip(t);
  if (!browser) return;
  const server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL('..', import.meta.url)),
    resolve: { dedupe: ['react', 'react-dom'] },
    esbuild: { jsx: 'automatic' },
    server: { host: '127.0.0.1', port: 0, fs: { allow: [fileURLToPath(new URL('../../..', import.meta.url))] } },
  });
  t.after(() => server.close());
  await server.listen();
  const page = await browser.newPage();
  await page.goto(`${server.resolvedUrls.local[0]}e2e/title-tooltips.html`);
  const target = page.getByTestId('title-control');
  const named = page.getByRole('button', { name: 'More information', exact: true });
  const tip = page.getByRole('tooltip');
  await named.waitFor();

  await target.hover();
  await tip.waitFor();
  assert.equal(await tip.count(), 1);
  assert.equal(await tip.textContent(), 'More information');
  // Chromium builds the native tip from title. Its empty value removes the second bubble.
  assert.equal(await target.getAttribute('title'), '');
  assert.equal(await named.count(), 1);
  await page.getByRole('button', { name: 'Next control' }).hover();
  await tip.waitFor({ state: 'detached' });
  assert.equal(await named.getAttribute('title'), 'More information');

  await page.keyboard.press('Tab');
  await tip.waitFor();
  assert.equal(await named.evaluate(button => button === document.activeElement), true);
  assert.equal(await named.getAttribute('title'), '');
  await page.keyboard.press('Tab');
  await tip.waitFor({ state: 'detached' });
  assert.equal(await named.getAttribute('title'), 'More information');
});
