import { createRequire } from 'node:module';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { text } from 'node:stream/consumers';
import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { createServer } from 'vite';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = fileURLToPath(new URL('..', import.meta.url));

test('a rejected fixture key can be corrected, saved and checked after reload', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'provider-'));
  const db = new Database(join(folder, 'fixture.sqlite'));
  t.after(() => db.close());
  db.exec('CREATE TABLE accepted (id INTEGER PRIMARY KEY)');
  const provider = {
    name: 'fixture-provider',
    configureServer(server) {
      server.middlewares.use('/provider', async (request, response) => {
        if (request.method === 'POST') {
          if (JSON.parse(await text(request)).token !== 'made-up-example') {
            response.statusCode = 422;
            response.end('Rejected');
            return;
          }
          db.prepare('INSERT INTO accepted DEFAULT VALUES').run();
        }
        response.end(db.prepare('SELECT id FROM accepted').get() ? 'Configured' : 'Missing');
      });
    },
  };
  const server = await createServer({
    configFile: false, root, plugins: [provider], cacheDir: join(folder, 'vite'),
    resolve: { dedupe: ['react', 'react-dom'] }, esbuild: { jsx: 'automatic' },
    server: { host: '127.0.0.1', port: 0 },
  });
  t.after(() => server.close());
  await server.listen();
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--mute-audio'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.on('pageerror', error => console.log(error.message.slice(0, 100)));
  await page.goto(server.resolvedUrls.local[0] + 'e2e/provider-form.html');
  const frame = page.frameLocator('iframe').first();
  const key = frame.locator('input[type=password]');
  await key.fill('wrong-example');
  await frame.getByRole('button', { name: 'Save key' }).click();
  await frame.getByRole('status').filter({ hasText: /rejected|failed/i }).waitFor({ timeout: 5000 });
  assert.equal(await key.inputValue(), 'wrong-example');
  assert.equal(db.prepare('SELECT id FROM accepted').get(), undefined);
  await key.fill('made-up-example');
  await key.press('Enter');
  await frame.getByRole('status').filter({ hasText: /done/i }).waitFor({ timeout: 5000 });
  await page.reload();
  await page.getByText('Configured').waitFor();
  assert.equal(await key.inputValue(), '');
  assert.equal(db.prepare('SELECT count(*) AS n FROM accepted').get().n, 1);
});
