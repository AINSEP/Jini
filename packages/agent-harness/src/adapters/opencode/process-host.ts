import type { ChildProcessByStdio } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { Readable, Writable } from 'node:stream';
import { launchChild } from '@jini-ai/platform/process';
import { scrubValue } from '../../stream-redaction.js';
import { loadOpenCodePackage } from './packages.js';

function unpackedPath(path: string) {
  return path.replace(/([/\\])app\.asar(?=[/\\])/u, '$1app.asar.unpacked');
}

async function seedPluginDependency(home: string) {
  // OpenCode waits for its config directory's plugin dependency before loading local plugins.
  // Link the matching installed SDK package so a fresh profile does not need a registry call.
  const packageName = '@opencode-ai/plugin';
  const pluginEntry = fileURLToPath(loadOpenCodePackage(packageName, () => import.meta.resolve('@opencode-ai/plugin')));
  const root = unpackedPath(dirname(dirname(pluginEntry)));
  const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as { version: string };
  const config = join(home, 'config', 'opencode');
  const modules = join(config, 'node_modules');
  const dependencies = { [packageName]: version };
  const lock = { lockfileVersion: 3, packages: { '': { dependencies }, ['node_modules/' + packageName]: { version } } };
  await mkdir(join(modules, '@opencode-ai'), { recursive: true });
  await Promise.all([
    symlink(root, join(modules, packageName), 'junction'),
    writeFile(join(config, 'package.json'), JSON.stringify({ private: true, dependencies })),
    writeFile(join(config, 'package-lock.json'), JSON.stringify(lock)),
  ]);
}

export async function createOpenCodeHome() {
  const home = await mkdtemp(join(tmpdir(), 'jini-opencode-'));
  try {
    await Promise.all(['config', 'cache', 'state', 'data'].map(dir => mkdir(join(home, dir))));
    await seedPluginDependency(home);
    return home;
  } catch (error) {
    await rm(home, { recursive: true, force: true });
    throw error;
  }
}

function platformNames() {
  const os = process.platform;
  const arch = process.arch;
  const name = `opencode-${os === 'win32' ? 'windows' : os}-${arch}`;
  const report = process.report.getReport() as { header: { glibcVersionRuntime?: string } };
  const glibc = Boolean(report.header.glibcVersionRuntime);
  const system = os === 'linux' && !glibc ? '-musl' : '';
  return arch === 'x64' ? [`${name}-baseline${system}`, name + system, name] : [name + system, name];
}

export function bundledOpenCode() {
  const manifest = loadOpenCodePackage('opencode-ai', () => import.meta.resolve('opencode-ai/package.json'));
  const vendor = createRequire(manifest);
  const filename = process.platform === 'win32' ? 'opencode.exe' : 'opencode';
  for (const name of platformNames()) {
    try {
      const root = dirname(vendor.resolve(name + '/package.json'));
      const binary = unpackedPath(join(root, 'bin', filename));
      if (existsSync(binary)) return binary;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'MODULE_NOT_FOUND') throw error;
    }
  }
  throw new Error('No executable OpenCode platform package is available for this host. Set openCodeBinaryPath to the unpacked executable.');
}

function readiness(child: ChildProcessByStdio<Writable, Readable, Readable>, diagnostics: () => string, signal?: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    // A turn stopped while its engine starts must not wait for the server.
    const aborted = () => failed(signal!.reason);
    if (!child.stdout) {
      reject(new Error('OpenCode did not provide a readiness stream.'));
      return;
    }
    const lines = createInterface({ input: child.stdout });
    const timer = setTimeout(() => failed(new Error('OpenCode server did not become ready.')), 30_000);
    const clean = () => {
      clearTimeout(timer);
      lines.close();
      child.off('exit', exited);
      child.off('error', failed);
      signal?.removeEventListener('abort', aborted);
    };
    const failed = (error: Error) => { clean(); reject(error); };
    const exited = () => failed(new Error(diagnostics() || 'OpenCode exited before becoming ready.'));
    child.once('exit', exited);
    child.once('error', failed);
    lines.on('line', line => {
      const endpoint = /listening on (http:\/\/127\.0\.0\.1:\d+)/u.exec(line)?.[1];
      if (!endpoint) return;
      clean();
      resolve(endpoint);
    });
    signal?.addEventListener('abort', aborted, { once: true });
    if (signal?.aborted) aborted();
  });
}

export interface OpenCodeProcessOptions {
  binary?: string;
  cwd: string;
  home: string;
  env: NodeJS.ProcessEnv;
  apiKey: string;
  config: Record<string, unknown>;
  /** Abandons a server that is not ready yet. */
  signal?: AbortSignal;
}

export type LoadClient = () => Promise<Pick<typeof import('@opencode-ai/sdk/v2'), 'createOpencodeClient'>>;

export async function startOpenCodeWithClient(options: OpenCodeProcessOptions, loadClient: LoadClient) {
  // Load the SDK before spawning, so a missing package never leaves a server behind.
  const { createOpencodeClient } = await loadClient();
  const binary = options.binary ?? bundledOpenCode();
  const secret = randomUUID();
  const env = Object.fromEntries(Object.entries(options.env).filter(
    ([name, value]) => !name.startsWith('OPENCODE_') && !name.includes(options.apiKey) && !value?.includes(options.apiKey),
  ));
  const serverEnv = {
      ...env,
      XDG_CONFIG_HOME: join(options.home, 'config'), XDG_DATA_HOME: join(options.home, 'data'),
      XDG_CACHE_HOME: join(options.home, 'cache'), XDG_STATE_HOME: join(options.home, 'state'),
      OPENCODE_TEST_HOME: options.home,
      OPENCODE_SERVER_PASSWORD: secret, OPENCODE_CONFIG_CONTENT: JSON.stringify(options.config),
      OPENCODE_DISABLE_AUTOUPDATE: 'true', OPENCODE_DISABLE_DEFAULT_PLUGINS: 'true', OPENCODE_DISABLE_MODELS_FETCH: 'true',
      OPENCODE_DISABLE_PROJECT_CONFIG: 'true',
  };
  options.signal?.throwIfAborted();
  const launched = launchChild({
    command: binary, args: ['serve', '--hostname', '127.0.0.1', '--port', '0'],
    cwd: options.cwd, stdio: ['pipe', 'pipe', 'pipe'], env: serverEnv,
  }, { wrapper: 'sibling' });
  const child = launched.child as ChildProcessByStdio<Writable, Readable, Readable>;
  const stop = async () => {
    await launched.stop({ graceMs: 3_000 });
    await launched.exited;
  };
  let stderr = '';
  child.stderr.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-4096); });
  try {
    const baseUrl = await readiness(child, () => scrubValue(stderr, options.apiKey), options.signal);
    const basic = Buffer.from(`opencode:${secret}`).toString('base64');
    const client = createOpencodeClient({
      baseUrl, directory: options.cwd,
      headers: { Authorization: `Basic ${basic}` },
    });
    child.stdout.resume();
    const target = { binary, env: serverEnv, cwd: options.cwd, home: options.home };
    return { client, stop, target, alive: () => child.exitCode === null && child.signalCode === null };
  } catch (error) {
    await stop();
    throw error;
  }
}
