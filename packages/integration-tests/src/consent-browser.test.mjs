/** Exercise the shipped bundles with every request fulfilled locally. Build cookie-consent first. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { holdTrackerTags } from '../../cookie-consent/dist/site/hold-trackers.js';
import { renderBanner } from '../../cookie-consent/dist/render/banner.js';

// The package runs under Vitest. The same cases also run directly with node --test.
const runner = process.env.VITEST ? await import('vitest') : await import('node:test');

const inline = `<script>const tag=document.createElement('script');tag.src='https://www.clarity.ms/tag/example';document.head.append(tag)</script>`;
const remote = '<script defer src="https://bat.bing.com/bat.js"></script>';
const before = '<script>window.order=["start"];window.hits=[]</script>';
const after = '<script src="/menu.js"></script><script>order.push("end")</script>';
const bundles = new Map([['/menu.js', 'order.push("menu")']]);
for (const name of ['client.min.js', 'extensions.min.js']) {
  bundles.set('/' + name, await readFile(new URL('../../cookie-consent/dist/' + name, import.meta.url), 'utf8'));
}

// Start Chrome once. Each new page has its own context, including its cookies and storage.
let browser;
let page;
const beforeSuite = runner.beforeAll ?? runner.before;
const afterSuite = runner.afterAll ?? runner.after;
beforeSuite(async () => {
  const executablePath = process.env.CHROMIUM_PATH ?? process.env.OBSERVABILITY_TEST_BROWSER;
  browser = await chromium.launch(executablePath ? { executablePath } : { channel: 'chrome' });
});
runner.beforeEach(async () => { page = await browser.newPage(); });
runner.afterEach(async () => { await page?.close(); });
afterSuite(async () => { await browser?.close(); });

for (const [name, tags] of [['inline', inline], ['mixed', remote + inline]]) {
  runner.test(name + ' theme waits for a decision and runs once', async () => {
    const errors = [];
    const requests = [];
    page.on('pageerror', error => errors.push(error.message));
    const client = { contract: 1, policy: 'fixture', regionMode: 'opt-out' };
    const banner = renderBanner({ mode: 'jini', client, copy: {} }, { clientSrc: '/client.min.js', extensionSrc: '/extensions.min.js' });
    const held = holdTrackerTags({ html: before + tags + after });
    const body = '<!doctype html><head>' + banner.head + '</head><body>' + held.html + banner.body;
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body });
      if (url.hostname !== 'site.example') requests.push(url.hostname);
      return route.fulfill({ contentType: 'text/javascript', body: bundles.get(url.pathname) ?? 'hits.push(document.currentScript.src)' });
    });
    await page.goto('https://site.example/');
    assert.deepEqual(requests, []);
    await page.evaluate(() => window.jiniConsent.set({ action: 'reject' }));
    assert.deepEqual(await page.evaluate(() => window.order), ['start', 'menu', 'end']);
    assert.deepEqual(requests, []);
    assert.deepEqual(errors, []);
    await page.evaluate(() => window.jiniConsent.set({ action: 'accept' }));
    await page.waitForFunction(n => window.hits.length === n, held.held.length, { timeout: 3000 });
    await page.evaluate(() => window.jiniConsent.set({ action: 'accept' }));
    await page.waitForLoadState('networkidle');
    assert.deepEqual(requests.sort(), held.held.map(item => item.host === 'clarity.ms' ? 'www.clarity.ms' : item.host).sort());
    assert.equal(await page.evaluate(() => window.hits.length), held.held.length);
    assert.deepEqual(errors, []);
  });
}
