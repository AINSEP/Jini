import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { app, BrowserWindow } from 'electron';
import { createAppWindow } from '../../../../packages/desktop-host/dist/electron/windows/index.js';

const id = 'ERR-AAAA-BBBB-CCCC-0001';
const server = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end(req.url === '/sibling' ? '<main>Sibling stays open</main>' : '<main>Renderer is ready</main>');
});

async function verifyCrash({ base }) {
  const records = [];
  const actions = [];
  let recover;
  const recovery = new Promise(resolve => { recover = resolve; });
  const window = createAppWindow({ url: `${base}/root`, title: 'Crash fixture', preloadPath: '',
    ports: { createBrowserWindow: options => new BrowserWindow(options), installNavigationPolicy() {} },
  }, { selftest: true, reporter: { record: ({ step }) => { records.push(step); return { errorId: id }; } },
    recover: ({ errorId, retry }) => { actions.push(errorId); recover(retry); },
  });
  // A distinct session keeps the healthy window out of the process being deliberately crashed.
  const sibling = new BrowserWindow({ show: false, webPreferences: { sandbox: true, partition: 'jini-crash-sibling' } });
  await Promise.all([once(window.webContents, 'did-finish-load'), sibling.loadURL(`${base}/sibling`)]);
  window.webContents.forcefullyCrashRenderer();
  const retry = await recovery;
  assert.deepEqual(records, ['Run desktop renderer']);
  assert.deepEqual(actions, [id]);
  const loaded = once(window.webContents, 'did-finish-load');
  retry();
  await loaded;
  assert.equal(await window.webContents.executeJavaScript('document.querySelector("main").textContent'), 'Renderer is ready');
  assert.equal(await sibling.webContents.executeJavaScript('document.querySelector("main").textContent'), 'Sibling stays open');
  assert.deepEqual(records, ['Run desktop renderer']);
  assert.deepEqual(actions, [id]);
}

async function runCrashContract({ server }) {
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    await verifyCrash({ base: `http://127.0.0.1:${server.address().port}` });
  } finally {
    server.close();
  }
}

// Electron does not become ready until its ESM entry point finishes evaluating.
// Let app.exit close the windows so window-all-closed cannot choose the exit status first.
void app.whenReady().then(() => runCrashContract({ server })).then(() => {
  process.stdout.write('native renderer crash contract verified\n', () => app.exit(0));
}, error => {
  console.error('Native renderer crash contract failed', error);
  app.exit(1);
});
