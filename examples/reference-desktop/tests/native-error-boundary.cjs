// Run with Electron after building the workspace, on a runner with a display server.
const { setTimeout: after } = require('node:timers/promises');
const { app, BrowserWindow, ipcMain } = require('electron');
const assert = require('node:assert/strict');
const { join } = require('node:path');

const ipcErrorId = 'ERR-0001-0002-0003-0004';
const rendererErrorId = 'ERR-0001-0002-0003-0005';
const url = 'data:text/html,<title>Native error contract</title>';

function rendererProbe({ window }) {
  return new Promise(resolve => {
    ipcMain.once('probe-result', (event, result) => {
      assert.equal(event.sender, window.webContents);
      resolve(result);
    });
    window.webContents.send('probe');
  });
}

async function verify() {
  const { runDesktopIpc } = await import('@jini-ai/desktop-host/electron');
  const { createAppWindowRecovery } = await import('@jini-ai/desktop-host/electron/windows');
  const window = new BrowserWindow({ show: false, webPreferences: { preload: join(__dirname, 'native-error-preload.cjs') } });
  const incidents = [];
  const reporter = { record: ({ step }) => {
    incidents.push(step);
    return { errorId: step === 'Read desktop preference' ? ipcErrorId : rendererErrorId };
  } };
  let resolveRecovery;
  const recovered = new Promise(resolve => { resolveRecovery = resolve; });
  const recovery = createAppWindowRecovery({ window, url }, { reporter, recover: resolveRecovery });
  ipcMain.handle('read-preference', (event, fail) => {
    if (event.sender !== window.webContents) throw new Error('Untrusted sender');
    return runDesktopIpc({
      step: 'Read desktop preference',
      message: 'The preference could not be read. Reopen the settings and try again.',
      work: () => {
        if (fail) throw new Error('/private/preference-canary');
        return 3;
      },
    }, { reporter });
  });
  await recovery.load();
  const reply = await rendererProbe({ window });
  assert.equal(reply.value, 3);
  assert.match(reply.error, /The preference could not be read\. Reopen the settings and try again\. \(error ERR-0001-0002-0003-0004\)$/u);
  assert.equal(reply.errorId, undefined);
  assert.deepEqual(incidents, ['Read desktop preference']);
  window.webContents.forcefullyCrashRenderer();
  const failure = await recovered;
  assert.equal(failure.errorId, rendererErrorId);
  assert.equal(typeof failure.retry, 'function');
  assert.deepEqual(incidents, ['Read desktop preference', 'Run desktop renderer']);
  window.destroy();
}

app.whenReady().then(() => Promise.race([
  verify(),
  after(15000).then(() => { throw new Error('Native error contract timed out'); }),
])).then(() => app.exit(0), error => { console.error(error); app.exit(1); });
