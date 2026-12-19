import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { launchChromiumOrSkip } from './browser-host.mjs';

async function fixture(t) {
  const browser = await launchChromiumOrSkip(t);
  if (!browser) return null;
  const server = await createServer({
    configFile: false, root: fileURLToPath(new URL('..', import.meta.url)),
    resolve: { dedupe: ['react', 'react-dom'] },
    esbuild: { jsx: 'automatic' },
    server: { host: '127.0.0.1', port: 0, fs: { allow: [fileURLToPath(new URL('../../..', import.meta.url))] } },
  });
  t.after(() => server.close());
  await server.listen();
  const page = await browser.newPage();
  return { page, url: `${server.resolvedUrls.local[0]}e2e/admin-theme-cascade.html` };
}

test('the host stylesheet beats AdminShell’s later low-specificity palette in Chromium', async (t) => {
  const mounted = await fixture(t);
  if (!mounted) return;
  const { page, url } = mounted;
  await page.goto(url);
  await page.getByRole('combobox', { name: 'Example' }).waitFor();
  await page.locator('style[data-jini-admin-theme]').waitFor({ state: 'attached' });
  const paints = () => {
    const root = getComputedStyle(document.documentElement);
    return ['--jini-theme-light-surface', '--jini-bg-panel'].map(key => root.getPropertyValue(key).trim());
  };
  assert.deepEqual(await page.evaluate(paints), ['#123456', '#123456']);
  assert.equal(await page.locator('[data-test-host-theme] ~ style[data-jini-admin-theme]').count(), 1);

  await page.goto(url + '?inline');
  await page.getByRole('combobox', { name: 'Example' }).waitFor();
  assert.deepEqual(await page.evaluate(paints), ['#aabbcc', '#123456']);
});

async function renderedPixel(page, glyph) {
  // Check the actual composited image, not CSS text or computed mask properties. The host's
  // square includes pixel (3, 3), which the stock V-shaped mask does not paint.
  const png = await glyph.screenshot();
  return await page.evaluate(async (data) => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + data;
    await image.decode();
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    return Array.from(context.getImageData(3, 3, 1, 1).data);
  }, png.toString('base64'));
}

test('the select paints the host glyph mask with the rendered control text color', async (t) => {
  const mounted = await fixture(t);
  if (!mounted) return;
  const { page, url } = mounted;
  await page.goto(url);
  const select = page.getByRole('combobox', { name: 'Example' });
  const glyph = select.locator('.jini-ui-select-trigger-chevron');
  assert.deepEqual(await renderedPixel(page, glyph), [180, 30, 90, 255]);
  await select.evaluate(button => { button.style.color = 'rgb(25, 95, 175)'; });
  assert.deepEqual(await renderedPixel(page, glyph), [25, 95, 175, 255]);
});
