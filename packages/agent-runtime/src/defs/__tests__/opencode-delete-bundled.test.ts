/**
 * The delete approval plugin must load from a host that bundled this package into one file, and from
 * an archive another process can not read. A small host is bundled into an empty directory, and the
 * staged plugin is loaded by a Node process that may read only that directory and the staged one.
 */
import { execFile } from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { afterEach, expect, it } from 'vitest';

const run = promisify(execFile);
const packageRoot = fileURLToPath(new URL('../../../', import.meta.url));
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

async function emptyDirectory() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'opencode-bundled-')));
  roots.push(root);
  return root;
}

/** The process OpenCode stands for: it loads the staged file and calls the plugin's hooks. */
const LOADER = `
import { readFileSync } from 'node:fs';
const [entry, directory, outside] = process.argv.slice(2);
let packageAccess = 'allowed';
try { readFileSync(outside); } catch (error) { packageAccess = error.code; }
const module = await import(entry);
const plugin = await module.default({ directory });
const config = { permission: { read: 'allow', 'b**a**s**h': 'deny' } };
await plugin.config(config);
const remove = command => plugin['tool.execute.before']({ tool: 'bash', callID: command }, { args: { command } })
  .then(() => 'ran', error => error.message);
const approved = await remove('rm approved.txt');
const denied = await remove('rm denied.txt');
process.stdout.write(JSON.stringify({ packageAccess, exports: Object.keys(module), config, approved, denied }));
`;

const host = (hookModule: string) => `
import { execFile } from 'node:child_process';
import { statSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createOpenCodeDeleteHook } from ${JSON.stringify(hookModule)};

const [root, outside] = process.argv.slice(2);
const cards = [];
const hook = createOpenCodeDeleteHook();
try {
  const env = await hook.prepare({ HOME: root });
  const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT);
  const entry = config.plugin[0];
  hook.begin({ input: { runId: 'owner-turn', cwd: root }, staged: { nativeDeleteApproval: { requestApproval: async proposal => {
    const approved = proposal.targets[0].realPath.endsWith('approved.txt');
    cards.push(approved);
    return approved ? { approved } : { approved, reason: 'Fixture refusal' };
  } } } });
  const staged = dirname(fileURLToPath(entry));
  const { stdout } = await promisify(execFile)(process.execPath, ['--permission',
    '--allow-fs-read=' + root, '--allow-fs-read=' + staged, root + '/loader.mjs', entry, root, outside]);
  process.stdout.write(JSON.stringify({ ...JSON.parse(stdout), ready: hook.isReady(), cards,
    mode: statSync(fileURLToPath(entry)).mode & 0o777, displayed: env.OPENCODE_CONFIG_CONTENT }));
} finally {
  await hook.close();
}
`;

async function packed() {
  const directory = await emptyDirectory();
  const { stdout } = await run('pnpm', ['pack', '--pack-destination', directory], { cwd: packageRoot });
  await run('tar', ['-xzf', stdout.trim().split('\n').at(-1)!, '-C', directory]);
  return join(directory, 'package');
}

it.each([['built', async () => packageRoot], ['packed', packed]] as const)(
  'loads the staged plugin of a bundled host without the %s package folder', async (_name, locate) => {
    const source = await locate();
    const root = await emptyDirectory();
    await build({
      stdin: { contents: host(join(source, 'dist/defs/opencode/delete-hook.js')), resolveDir: root, sourcefile: 'host.js' },
      bundle: true, format: 'esm', platform: 'node', outfile: join(root, 'host.mjs'),
      nodePaths: [join(packageRoot, 'node_modules')], logLevel: 'silent',
    });
    await writeFile(join(root, 'loader.mjs'), LOADER);
    for (const name of ['approved.txt', 'denied.txt']) await writeFile(join(root, name), 'fixture');
    const { stdout } = await run(process.execPath, [join(root, 'host.mjs'), root, join(packageRoot, 'package.json')], { cwd: root });
    const result = JSON.parse(stdout);
    expect(result).toMatchObject({ packageAccess: 'ERR_ACCESS_DENIED', exports: ['default'], ready: true,
      config: { permission: { read: 'allow' } }, approved: 'ran', denied: expect.stringContaining('Fixture refusal'), cards: [true, false] });
    expect(result.config.permission).toEqual({ read: 'allow' });
    if (process.platform !== 'win32') expect(result.mode).toBe(0o600);
    expect(result.displayed).not.toContain('credential');
  }, 120_000);
