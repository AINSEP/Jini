import { execFile } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ProgramFailure, runProgram, type ProgramRequest } from '../process.js';
import { createConfinement, folderBytes, footprintBytes, memoryBudget, platformSandbox, processTreeBytes, runConfined, SandboxUnavailable, unconfined } from '../sandbox/index.js';
import { linuxSandbox, lockdownSource } from '../sandbox/linux.js';
import { literal, macProfile, macSandbox } from '../sandbox/macos.js';

let root: string;
const scope = { readable: [], writable: [] };
const invocation = { command: process.execPath, args: ['--version'] };

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'native-sandbox-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

test('macOS profiles deny network and other executable paths while permitting scoped reads and writes', () => {
  const home = '/Users/operator';
  const job = home + '/private/work/job';
  const profile = macProfile({
    program: home + '/program',
    home,
    hidden: [home + '/private'],
    readable: ['/', '/Users', home, '/System/Volumes/Data' + home, '/Apps/Program', job],
    writable: [job + '/out'],
  });
  expect(profile).toContain('(deny network*)\n(deny file-write*)');
  expect(profile).toContain('(deny file-read*)\n(allow file-read* (subpath "/System/Library")');
  expect(profile).toContain('(deny file-read* (subpath "/Users/operator")');
  const reads = profile.split('\n').filter(line => line.startsWith('(allow file-read*')).at(-1);
  expect(reads).toBe('(allow file-read* (subpath "/Apps/Program") (subpath "' + job + '") (literal "' + home + '/program"))');
  expect(profile).toContain('(allow file-write* (subpath "' + job + '/out")');
  expect(profile.endsWith('(deny process-exec*)\n(allow process-exec (literal "' + home + '/program"))')).toBe(true);
});

test('Seatbelt string literals escape quotes and backslashes and reject unsafe paths', () => {
  expect(literal('/a "quoted"/one\\two')).toBe('"/a \\"quoted\\"/one\\\\two"');
  for (const bad of ['relative/path', '', '/a\nb', '/a\x00b', '/a\x7fb']) {
    expect(() => literal(bad)).toThrow('absolute and have no control characters');
  }
});

test('macOS wrapper resolves program links and classifies launcher failures', async () => {
  const link = join(root, 'program');
  await symlink(process.execPath, link);
  const launcher = join(root, 'launcher');
  await writeFile(launcher, '#!/bin/sh\n', { mode: 0o755 });
  const sandbox = macSandbox({ launcher, programFileOnly: true });
  const wrapped = await sandbox.wrap({ ...invocation, command: link }, scope);
  expect(wrapped.command).toBe(launcher);
  expect(wrapped.args.slice(2)).toEqual([await realpath(process.execPath), '--version']);
  expect(wrapped.args[1]).not.toContain('(subpath "' + (await realpath(process.execPath)).slice(0, -5) + '")');
  await expect(macSandbox({ launcher: join(root, 'missing') }).ready!()).rejects.toBeInstanceOf(SandboxUnavailable);
  expect(sandbox.refusal(new ProgramFailure('launch failed', 'sandbox-exec: setup failed'))).toBeInstanceOf(SandboxUnavailable);
  expect(sandbox.refusal(new ProgramFailure('launch failed', 'program error'))).toBeUndefined();
});

test('the staging-only scope rejects writable mounts that resolve outside the job', async () => {
  const staging = join(root, 'work', 'job');
  const outside = join(root, 'outside');
  await mkdir(staging, { recursive: true });
  await mkdir(outside);
  const escape = join(staging, 'link');
  await symlink(outside, escape);
  const writable = { staging, readable: [staging], writable: [escape] };
  const mac = macSandbox({ launcher: process.execPath, work: join(root, 'work'), policy: 'staging-only' });
  const linux = linuxSandbox({ work: join(root, 'work') });
  await expect(mac.wrap(invocation, writable)).rejects.toThrow('outside the job');
  await expect(linux.wrap(invocation, writable)).rejects.toThrow('outside the job');
});

test('Linux requires a successful probe and assembles a read-only program and staged writable mounts', async () => {
  const staging = join(root, 'work', 'job');
  const writable = join(staging, 'out');
  const helper = join(root, 'lockdown');
  await mkdir(writable, { recursive: true });
  const seen: ProgramRequest[] = [];
  const sandbox = linuxSandbox({
    work: join(root, 'work'),
    helper,
    probeProcess: async request => {
      seen.push(request);
      return 'sandbox-probe-confined';
    },
  });
  const launch = await sandbox.wrap(invocation, { staging, readable: [staging], writable: [writable] });
  expect(seen[0]?.args.slice(-4)).toEqual(['/sandbox-lockdown', '--', '/sandbox-lockdown', '--probe']);
  expect(launch.command).toBe('/usr/bin/bwrap');
  expect(launch.args).toEqual(expect.arrayContaining(['--new-session', '--unshare-user', '--die-with-parent']));
  const mountArgs = launch.args.slice(launch.args.indexOf(helper) - 1);
  expect(mountArgs).toEqual([
    '--ro-bind', helper, '/sandbox-lockdown', '--ro-bind', await realpath(process.execPath), '/engine/program',
    '--ro-bind', await realpath(staging), await realpath(staging), '--bind', await realpath(writable), await realpath(writable),
    '--remount-ro', '/', '--', '/sandbox-lockdown', await realpath(writable), '--', '/engine/program', '--version',
  ]);
  const broken = linuxSandbox({ helper, probeProcess: async () => 'unconfirmed' });
  await expect(broken.wrap(invocation, scope)).rejects.toThrow('did not confirm filesystem isolation');
  expect(sandbox.refusal(new ProgramFailure('launch failed', 'bwrap: namespace failed'))?.message).toContain('namespace creation failed');
});

test('unsupported platforms fail closed, with explicit passthrough available to the host', async () => {
  await expect(platformSandbox({ platform: 'win32' }).wrap(invocation, scope)).rejects.toBeInstanceOf(SandboxUnavailable);
  await expect(unconfined().wrap(invocation, scope)).resolves.toBe(invocation);
  await expect(linuxSandbox().wrap(invocation, scope)).rejects.toThrow('lockdown helper paths are required');
});

test('Linux lockdown helper builds and the real probe either confirms isolation or fails closed', async () => {
  if (process.platform !== 'linux' || process.arch !== 'x64') {
    await expect(linuxSandbox().ready!()).rejects.toThrow('lockdown helper paths are required');
    return;
  }
  const helper = join(root, 'lockdown');
  await promisify(execFile)('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', lockdownSource, '-o', helper], { timeout: 10_000 });
  const sandbox = linuxSandbox({ helper });
  let unavailable: unknown;
  try { await sandbox.ready!(); }
  catch (error) { unavailable = error; }
  if (unavailable) {
    expect(unavailable).toBeInstanceOf(SandboxUnavailable);
    expect(String(unavailable)).toContain('Bubblewrap probe:');
    await expect(sandbox.wrap(invocation, scope)).rejects.toBeInstanceOf(SandboxUnavailable);
  } else {
    const wrapped = await sandbox.wrap({ command: '/bin/true', args: [] }, scope);
    await expect(runProgram(request(wrapped))).resolves.toBe('');
  }
}, 30_000);

function request(command: { command: string; args: readonly string[] }): ProgramRequest {
  return { ...command, label: 'Test job', signal: new AbortController().signal, timeout: 5000, maxStdout: 4096,
    messages: { timeout: 'timeout', overflow: 'overflow', refused: 'refusal' }, refuses: () => false };
}

test('memory counters clamp budgets and total only descendant RSS', () => {
  const gib = 1024 ** 3;
  expect([4, 8, 64].map(value => memoryBudget(value * gib))).toEqual([1.5 * gib, 2 * gib, 4 * gib]);
  expect(processTreeBytes('bad\n100 1 10\n101 100 20\n102 101 30\n200 1 999\n201 200 -1', 100)).toBe(60 * 1024);
  expect(processTreeBytes('', 100)).toBeUndefined();
  expect(footprintBytes('program [42]: Footprint: 62611456 B')).toBe(62_611_456);
  expect(footprintBytes('Summary Footprint: 99 B')).toBeUndefined();
  expect(footprintBytes('Footprint: 10 MB')).toBeUndefined();
});

test('the disk walk counts file sizes without following links and stops at the entry budget', async () => {
  const job = join(root, 'job');
  const outside = join(root, 'outside');
  await mkdir(job);
  await mkdir(outside);
  await writeFile(join(outside, 'large'), Buffer.alloc(100_000));
  await writeFile(join(job, 'small'), Buffer.alloc(8));
  const link = join(job, 'link');
  await symlink(outside, link);
  expect(await folderBytes([job, join(root, 'missing')], 3)).toBe(8 + (await lstat(link)).size);
  expect(await folderBytes([job], 1)).toBe(Infinity);
});

test('passes the wrapped command and budget signal to the injected runner', async () => {
  const wrapped = { command: '/sandbox', args: ['--', invocation.command, ...invocation.args] };
  let watchSignal: AbortSignal | undefined;
  const confinement = createConfinement({ root, overrides: {
    sandbox: { ...unconfined(), wrap: async () => wrapped },
    limits: { diskBytes: 64, diskEntries: 10, memoryBytes: 64, tickMs: 20 },
    memory(pid, report, signal) {
      expect(pid).toBe(12345);
      watchSignal = signal;
      report(65);
    },
    async runner(input) {
      expect(input).toMatchObject(wrapped);
      input.started!(12345);
      input.signal.throwIfAborted();
      throw new Error('The memory budget was not applied');
    },
  } });
  await expect(runConfined(request(invocation), scope, confinement)).rejects.toThrow('memory budget');
  expect(watchSignal?.aborted).toBe(true);
});

test.each([false, true])('lets an injected runner request an immediate budget kill (%s)', async hardKillOnBreach => {
  const pid = 12345;
  const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
  try {
    const confinement = createConfinement({ root, overrides: {
      sandbox: unconfined(),
      limits: { diskBytes: 64, diskEntries: 10, memoryBytes: 64, tickMs: 20 },
      memory(_pid, report) {
        report(65);
        report(66);
      },
      async runner(input) {
        input.started!(pid);
        expect(kill.mock.calls).toEqual(hardKillOnBreach
          ? [[process.platform === 'win32' ? pid : -pid, 'SIGKILL']]
          : []);
        input.signal.throwIfAborted();
        throw new Error('The memory budget was not applied');
      },
      hardKillOnBreach,
    } });
    await expect(runConfined(request(invocation), scope, confinement)).rejects.toMatchObject({
      code: 'unavailable', message: 'Test job exceeded the memory budget for one job.',
    });
  } finally {
    kill.mockRestore();
  }
});

test('disk and memory budget breaches stop the confined launch and name the budget', async () => {
  await writeFile(join(root, 'large'), Buffer.alloc(512));
  const running = request({ command: process.execPath, args: ['-e', 'setInterval(() => {}, 100)'] });
  const limits = { diskBytes: 64, diskEntries: 10, memoryBytes: 64, tickMs: 20 };
  const disk = createConfinement({ root, overrides: { sandbox: unconfined(), limits, memory: () => undefined } });
  const memory = createConfinement({ root, overrides: { sandbox: unconfined(), limits, memory: (_, report) => report(65) } });
  await expect(runConfined(running, { readable: [], writable: [root] }, disk)).rejects.toThrow('disk space budget');
  await expect(runConfined(running, scope, memory)).rejects.toThrow('memory budget');
});


test('Seatbelt permits native reads within staging and denies sibling files when available', async () => {
  const sandbox = macSandbox({ home: root });
  if (process.platform !== 'darwin') {
    await expect(sandbox.ready!()).rejects.toMatchObject({ code: 'unavailable' });
    return;
  }
  const staging = join(root, 'staging');
  const allowed = join(staging, 'source.txt');
  const denied = join(root, 'private.txt');
  await mkdir(staging);
  await writeFile(allowed, 'staged data');
  await writeFile(denied, 'private data');
  const scope = { readable: [staging], writable: [] };
  const launch = (path: string) => sandbox.wrap({ command: '/bin/cat', args: [path] }, scope);
  await expect(runProgram(request(await launch(allowed)))).resolves.toBe('staged data');
  await expect(runProgram(request(await launch(denied)))).rejects.toMatchObject({
    name: 'ProgramFailure',
    stderr: expect.stringMatching(/Operation not permitted|Permission denied/),
  });
});


test('Linux lockdown allows writes only to the scoped output overlay', async () => {
  if (process.platform !== 'linux' || process.arch !== 'x64') {
    await expect(linuxSandbox().ready!()).rejects.toMatchObject({ code: 'unavailable' });
    return;
  }
  const work = join(root, 'work');
  const staging = join(work, 'job');
  const output = join(staging, 'out');
  const source = join(root, 'program.c');
  const executable = join(root, 'program');
  const helper = join(root, 'lockdown');
  const stagedFile = join(staging, 'input.txt');
  const outsideFile = join(root, 'private.txt');
  const result = join(output, 'result.txt');
  await mkdir(output, { recursive: true });
  await writeFile(stagedFile, 'read only');
  await writeFile(outsideFile, 'private');
  await writeFile(source, `
    #include <stdio.h>
    int main(int argc, char **argv) {
      if (argc != 4) return 1;
      FILE *input = fopen(argv[1], "r");
      if (!input || fgetc(input) != 'r' || fclose(input) != 0) return 2;
      if (fopen(argv[1], "a") || fopen(argv[2], "r")) return 3;
      FILE *output = fopen(argv[3], "w");
      if (!output || fputs("written", output) < 0 || fclose(output) != 0) return 4;
      return 0;
    }
  `);
  const cc = promisify(execFile);
  await Promise.all([
    cc('cc', ['-std=c11', '-Wall', '-Wextra', '-Werror', lockdownSource, '-o', helper], { timeout: 10_000 }),
    cc('cc', ['-std=c11', '-Wall', '-Wextra', '-Werror', source, '-o', executable], { timeout: 10_000 }),
  ]);
  const invocation = { command: executable, args: [stagedFile, outsideFile, result] };
  const scope = { staging, readable: [staging], writable: [output] };
  const sandbox = linuxSandbox({ work, helper });
  try {
    await sandbox.ready!();
  } catch (error) {
    expect(error).toBeInstanceOf(SandboxUnavailable);
    await expect(sandbox.wrap(invocation, scope)).rejects.toMatchObject({ code: 'unavailable' });
    await expect(readFile(result)).rejects.toMatchObject({ code: 'ENOENT' });
    return;
  }
  const wrapped = await sandbox.wrap(invocation, scope);
  await expect(runProgram(request(wrapped))).resolves.toBe('');
  await expect(readFile(result, 'utf8')).resolves.toBe('written');
  await expect(readFile(stagedFile, 'utf8')).resolves.toBe('read only');
  await expect(readFile(outsideFile, 'utf8')).resolves.toBe('private');
}, 30_000);

test('programs adds only the resolved helper files to the macOS launch profile', async () => {
  const helper = join(root, 'helper');
  const link = join(root, 'alias');
  await writeFile(helper, '', { mode: 0o755 });
  await symlink(helper, link);
  const sandbox = platformSandbox({
    platform: 'darwin', launcher: process.execPath, programFileOnly: true, programs: [link, helper],
  });
  const profile = (await sandbox.wrap(invocation, scope)).args[1]!;
  const paths = [process.execPath, helper];
  const literals = (await Promise.all(paths.map(path => realpath(path)))).map(path => '(literal ' + literal(path) + ')').join(' ');
  expect(profile).toContain('(allow file-read* ' + literals + ')');
  expect(profile).toContain('(allow process-exec ' + literals + ')');
  expect(profile).not.toContain('(subpath ' + literal(await realpath(root)) + ')');
  const invalid = macSandbox({ launcher: process.execPath, programs: ['relative'] });
  await expect(invalid.wrap(invocation, scope)).rejects.toThrow('absolute');
});
