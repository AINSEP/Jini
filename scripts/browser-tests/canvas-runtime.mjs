import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canvasPage, connectPage, pollUntil } from './canvas-devtools.mjs';

const packages = fileURLToPath(new URL('../../packages/canvas/', import.meta.url));
const referenceWeb = fileURLToPath(new URL('../../examples/reference-web/', import.meta.url));
const referenceDesktop = fileURLToPath(new URL('../../examples/reference-desktop/', import.meta.url));
const electronFixture = fileURLToPath(new URL('./canvas-electron.mjs', import.meta.url));

const viteFixture = `
  import { createServer } from 'vite';
  const [root, cacheDir] = process.argv.slice(1);
  const server = await createServer({
    configFile: false, root, cacheDir,
    resolve: { dedupe: ['react', 'react-dom'] },
    optimizeDeps: { entries: ['e2e/index.html'] },
    server: { host: '127.0.0.1', port: 0, watch: null, fs: { allow: [root, cacheDir] } },
  });
  await server.listen();
  console.log('canvas-fixture-port=' + server.httpServer.address().port);
`;

async function launch(context, createProcess) {
  const directory = await mkdtemp(join(tmpdir(), 'jini-canvas-browser-'));
  const { executable, args, options } = createProcess(directory);
  const child = spawn(executable, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  let result;
  child.stdout.on('data', (chunk) => { stdout = (stdout + chunk).slice(-12_000); });
  child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-12_000); });
  const done = new Promise((resolve) => {
    child.once('error', (failure) => { result = { code: 1, failure }; resolve(result); });
    child.once('close', (code, signal) => { result ??= { code, signal }; resolve(result); });
  });
  context.after(async () => {
    if (!result) child.kill('SIGKILL');
    await done;
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  });
  return { directory, done, result: () => result, logs: () => ({ stdout, stderr }) };
}

function requireLiveChild(child, name) {
  const result = child.result();
  if (!result) return;
  const { stderr } = child.logs();
  const { code, signal, failure } = result;
  throw new Error(`${name} exited before the browser test was ready (${code ?? signal}). ${stderr}`, { cause: failure });
}

export async function serveCanvasFixture(context) {
  const vite = await launch(context, (cache) => ({
    executable: processExecutable,
    args: ['--input-type=module', '-e', viteFixture, packages, cache],
    options: { cwd: referenceWeb },
  }));
  const port = await pollUntil(() => {
    requireLiveChild(vite, 'Vite');
    return vite.logs().stdout.match(/canvas-fixture-port=(\d+)/u)?.[1];
  }, 'the Vite fixture server');
  return `http://127.0.0.1:${port}/e2e/`;
}

const processExecutable = process.execPath;

async function debugPort(chrome) {
  requireLiveChild(chrome, 'Chromium');
  const path = join(chrome.directory, 'DevToolsActivePort');
  try { return (await readFile(path, 'utf8')).split('\n')[0]; }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  }
}

export async function launchChromium(context) {
  const chrome = await launch(context, (profile) => ({
    executable: process.env.CANVAS_CHROMIUM_BIN ?? 'chromium',
    args: ['--headless', '--no-sandbox', '--lang=en-US', '--disable-gpu', '--disable-dev-shm-usage', '--no-first-run', '--disable-background-networking',
      `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'],
  }));
  // A browser-owned ephemeral port avoids collisions with parallel tests and desktop services.
  const port = await pollUntil(() => debugPort(chrome), 'the Chromium debugging port');
  const tabs = await fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json());
  const websocket = tabs.find(tab => tab.type === 'page')?.webSocketDebuggerUrl;
  if (!websocket) throw new Error('Chromium did not start a debuggable page.');
  const session = await connectPage(websocket);
  context.after(session.close);
  await session.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 840, deviceScaleFactor: 1, mobile: false });
  return canvasPage(session);
}

function electronExecutable() {
  const executable = process.env.CANVAS_ELECTRON_BIN;
  if (executable) return executable;
  const result = spawnSync(processExecutable, ['--input-type=module', '-e', "import electron from 'electron'; process.stdout.write(electron);"], {
    cwd: referenceDesktop, encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error(`Install the reference desktop Electron binary or set CANVAS_ELECTRON_BIN. ${result.stderr}`);
  return result.stdout;
}

export async function runElectron(context, url) {
  const executable = electronExecutable();
  const electron = await launch(context, (profile) => ({
    executable,
    args: ['--no-sandbox', '--disable-gpu', '--ozone-platform=headless', `--user-data-dir=${profile}`, electronFixture, url],
    options: { env: { ...process.env, XDG_CONFIG_HOME: profile, XDG_CACHE_HOME: profile } },
  }));
  const result = await electron.done;
  const { stdout, stderr } = electron.logs();
  if (result.code !== 0) throw new Error(`Electron did not complete the native Canvas fixture. ${stderr}`, { cause: result.failure });
  const output = stdout.split('\n').find(line => line.startsWith('canvas-native-artifacts='));
  if (!output) throw new Error('Electron produced no native Canvas artifact results.');
  return JSON.parse(output.slice('canvas-native-artifacts='.length));
}
