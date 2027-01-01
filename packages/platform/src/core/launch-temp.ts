import { execFile } from 'node:child_process';
import { constants, promises as fs, type Stats } from 'node:fs';
import { hostname, platform } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { readProcessEnvironment, windowsPowerShell } from '../windows-system-tools.js';
import { linuxBootIdentity } from './linux-boot-identity.js';
import { errorCodeOf } from '@jini-ai/core/primitives/errors';

const marker = '.jini-owner.json';
const launchName = /^jini-(?:(?:claude-config|codex-home|system-prompt-overlay)-[A-Za-z0-9_-]+-|(?:claude-mcp|cli-app|opencode|opencode-delete)-)?[A-Za-z0-9]{6}$/;
const system = platform();
const host = hostname();
// A PID only identifies a process within its namespace, even on a shared temporary volume.
async function pidNamespace() {
  if (system !== 'linux') return system;
  return optionalIdentity(() => fs.readlink('/proc/self/ns/pid'));
}

async function optionalIdentity(read: () => Promise<string | undefined>, retry = true): Promise<string | undefined> {
  try { return await read(); }
  catch (error) {
    if (retry && errorCodeOf({ error }) === 'EINTR') return optionalIdentity(read, false);
    return undefined;
  }
}
const commandOptions = { timeout: 3000, windowsHide: true, maxBuffer: 4096 };
const powershell = ['-NoProfile', '-NonInteractive', '-Command'];

async function linuxStart(pid: number) {
  const boot = await optionalIdentity(async () => linuxBootIdentity()?.id);
  const stat = await fs.readFile('/proc/' + pid + '/stat', 'utf8');
  // The parenthesized command can contain spaces and closing parentheses. Start ticks are field 22.
  const ticks = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
  if (!boot || !ticks || !/^\d+$/.test(ticks)) return undefined;
  return 'linux:' + boot + ':' + ticks;
}

async function processStart(pid: number): Promise<string | undefined> {
  if (system === 'linux') return linuxStart(pid);
  const execute = promisify(execFile);
  if (system === 'win32') {
    const command = '(Get-Process -Id ' + pid + ' -ErrorAction Stop).StartTime.ToUniversalTime().Ticks';
    const { stdout } = await execute(windowsPowerShell(), [...powershell, command], commandOptions);
    return /^\d+$/.test(stdout.trim()) ? 'win32:' + stdout.trim() : undefined;
  }
  const { stdout } = await execute('/bin/ps', ['-p', String(pid), '-o', 'lstart='],
    { ...commandOptions, env: { LC_ALL: 'C', TZ: 'UTC' } });
  const time = Date.parse(stdout.trim() + ' UTC');
  return Number.isFinite(time) ? 'unix:' + time : undefined;
}

async function writerStart() {
  // A restricted host can deny process metadata. Such a record permits only a definite ESRCH.
  const estimate = 'estimated:' + Math.round(Date.now() - process.uptime() * 1000);
  return await optionalIdentity(() => processStart(process.pid)) ?? estimate;
}

/** Record ownership of a newly allocated launch folder, before putting any run data in it. */
export async function recordLaunchTempOwner({ directory }: { directory: string }, _options = {}): Promise<string> {
  const info = await fs.lstat(directory);
  if (!info.isDirectory()) throw new Error('Expected a private launch directory');
  const start = await writerStart();
  const owner = { version: 1, host, namespace: await pidNamespace(), pid: process.pid, start, name: basename(directory), dev: info.dev, ino: info.ino };
  await fs.writeFile(join(directory, marker), JSON.stringify(owner), { flag: 'wx', mode: 0o600 });
  return directory;
}

/** Allocate an engine-owned launch folder. Only an empty allocation is rolled back on failure. */
export async function createLaunchTempDirectory({ prefix }: { prefix: string }, _options = {}): Promise<string> {
  const directory = await fs.mkdtemp(prefix);
  try { return await recordLaunchTempOwner({ directory }); }
  catch (error) {
    try { await fs.rmdir(directory); }
    catch (cleanup) {
      if (errorCodeOf({ error: cleanup }) !== 'ENOENT') {
        throw new AggregateError([error, cleanup], 'Launch directory setup and rollback failed', { cause: error });
      }
    }
    throw error;
  }
}

type Owner = { pid: number; start: string };
function decode(text: string, directory: string, info: Stats, namespace: string | undefined): Owner | undefined {
  const row = JSON.parse(text);
  if (row?.version !== 1 || row.host !== host || row.name !== basename(directory)) return;
  if (!row.namespace || row.namespace !== namespace) return;
  if (row.dev !== info.dev || row.ino !== info.ino) return;
  return processIdentity(row);
}

function processIdentity(row: Owner): Owner | undefined {
  if (!Number.isSafeInteger(row.pid) || row.pid <= 0 || row.pid > 0x7fffffff) return;
  if (typeof row.start !== 'string' || !/^(?:linux:[0-9a-f-]{36}|win32|unix|estimated):\d+$/.test(row.start)) return;
  return { pid: row.pid, start: row.start };
}

async function ownerGone({ pid, start }: Owner) {
  try { process.kill(pid, 0); }
  catch (error) { return errorCodeOf({ error }) === 'ESRCH'; }
  if (start.startsWith('estimated:')) return false;
  const current = await processStart(pid);
  return current !== undefined && current.split(':')[0] === start.split(':')[0] && current !== start;
}

async function ours(path: string, info: Stats) {
  if (system !== 'win32') return info.uid === process.getuid?.();
  // Node's Windows uid is always zero. Compare the actual ACL owner to our account SID.
  const command = '(Get-Acl -LiteralPath $env:LAUNCH_PATH).GetOwner([System.Security.Principal.SecurityIdentifier]).Value -eq [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value';
  const { stdout } = await promisify(execFile)(windowsPowerShell(), [...powershell, command],
    { ...commandOptions, env: { ...readProcessEnvironment(), LAUNCH_PATH: path } });
  return stdout.trim() === 'True';
}

function same(a: Stats, b: Stats) {
  return a.dev === b.dev && a.ino === b.ino && a.uid === b.uid;
}

async function readOwner(directory: string, root: Stats) {
  const path = join(directory, marker);
  const before = await fs.lstat(path);
  if (!before.isFile() || before.nlink !== 1 || before.size > 1024 || !await ours(path, before)) return undefined;
  const file = await fs.open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | constants.O_NONBLOCK);
  try {
    if (!same(before, await file.stat())) return undefined;
    return decode(await file.readFile('utf8'), directory, root, await pidNamespace());
  } finally { await file.close(); }
}

async function abandoned(directory: string) {
  const root = await fs.lstat(directory);
  if (!root.isDirectory() || !await ours(directory, root)) return false;
  const owner = await readOwner(directory, root);
  if (!owner || !await ownerGone(owner)) return false;
  const current = await fs.lstat(directory);
  return current.isDirectory() && same(root, current);
}

async function plainDirectory(path: string): Promise<boolean> {
  const parent = dirname(path);
  if (parent !== path && !await plainDirectory(parent)) return false;
  return (await fs.lstat(path)).isDirectory();
}

/** Check direct children only. Uncertain provenance or process state always leaves a folder alone. */
export async function sweepLaunchTempDirectories({ parent, report }: { parent: string; report: (error: unknown) => void },
  { remove = fs.rm }: { remove?: typeof fs.rm } = {}): Promise<void> {
  const base = resolve(parent);
  const reportRead = (error: unknown) => {
    if (!(error instanceof SyntaxError) && errorCodeOf({ error }) !== 'ENOENT') report(error);
    return false;
  };
  if (!await plainDirectory(base).catch(reportRead)) return;
  const names = await fs.readdir(base).catch(error => {
    reportRead(error);
    return [];
  });
  for (const name of names.filter(entry => launchName.test(entry))) {
    const path = join(base, name);
    if (!await abandoned(path).catch(reportRead)) continue;
    try { await remove(path, { recursive: true }); }
    catch (error) { report(error); }
  }
}
