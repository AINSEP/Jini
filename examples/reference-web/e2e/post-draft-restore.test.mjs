import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { launchChromiumOrSkip } from './browser-host.mjs';

async function openFixture(t) {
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
  return { page, url: `${server.resolvedUrls.local[0]}e2e/post-draft-restore.html` };
}

test('real Restore button and watch apply the same draft, with no effect during preparation', async t => {
  const fixture = await openFixture(t);
  if (!fixture) return;
  const { page, url } = fixture;
  await page.goto(url);
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  const direct = await page.evaluate(() => window.restoreFixture.state());
  assert.equal(direct.workingCopy, 'Recovered');
  assert.deepEqual(direct.inputs, [{ id: 'post-1', expectedDraftRevision: 'draft-1', action: 'restore' }]);

  await page.goto(url);
  await page.getByRole('button', { name: 'Restore', exact: true }).waitFor();
  const watched = await page.evaluate(async () => {
    const fixture = window.restoreFixture;
    const pending = fixture.watch();
    const during = fixture.state();
    fixture.release();
    return { during, outcome: await pending };
  });
  assert.deepEqual(watched, { during: { workingCopy: 'Saved', inputs: [] }, outcome: 'submitted' });
  await page.waitForFunction(() => document.querySelector('input').value === 'Recovered');
  assert.deepEqual(await page.evaluate(() => window.restoreFixture.state()), direct);
});

test('watched Restore stops for an interrupt, a stale handle, or editor changes', async t => {
  const fixture = await openFixture(t);
  if (!fixture) return;
  const { page, url } = fixture;
  for (const [interrupt, expected] of [['abort', 'interrupted'], ['replace', 'stale'], ['edit', 'review']]) {
    await page.goto(url);
    await page.getByRole('button', { name: 'Restore', exact: true }).waitFor();
    const result = await page.evaluate(async interrupt => {
      const fixture = window.restoreFixture;
      const pending = fixture.watch();
      fixture[interrupt]();
      fixture.release();
      return { outcome: await pending, ...fixture.state() };
    }, interrupt);
    assert.deepEqual(result, { outcome: expected, workingCopy: interrupt === 'edit' ? 'My edit' : 'Saved', inputs: [] });
  }
});
