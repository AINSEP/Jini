import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { nodeLoginShellPorts, type LoginShellPorts } from '../child-environment.js';
import { omitEnvironmentKeys } from '@jini-ai/core/contracts/runtime';

describe('omitEnvironmentKeys', () => {
  it('omits scoped overrides without changing the parent or reporting their values', () => {
    const parent = Object.freeze({ PATH: '/bin', STORE: '/private/value', SKILLS: '', OTHER: 'keep' });
    const result = omitEnvironmentKeys({ env: parent, keys: ['STORE', 'SKILLS', 'ABSENT'] });
    expect(result).toEqual({ env: { PATH: '/bin', OTHER: 'keep' }, omitted: ['STORE', 'SKILLS'] });
    expect(parent.STORE).toBe('/private/value');
  });

  it('removes every Windows case variant and reports a key only once', () => {
    expect(omitEnvironmentKeys({ env: { store: 'one', STORE: 'two', Store: 'three', PATH: '/bin' },
      keys: ['STORE', 'STORE'] }, { caseInsensitive: true })).toEqual({ env: { PATH: '/bin' }, omitted: ['STORE'] });
  });

  it('keeps distinct POSIX names and ignores unset keys', () => {
    expect(omitEnvironmentKeys({ env: { store: 'keep', STORE: undefined }, keys: ['STORE'] })).toEqual({
      env: { store: 'keep' }, omitted: [],
    });
  });
});

import { readLoginShellEnvironment } from '../child-environment.js';

it('login-shell parity exposes operator credentials while withholding daemon secrets before AND after profiles', async () => {
  const result = await readLoginShellEnvironment({
    baseEnv: { HOME: '/operator', PATH: '/bin', HOST_INTEGRATIONS_ROOT_KEY: 'root-secret', JINI_DAEMON_TOKEN: 'bridge-secret', DATABASE_URL: 'database-secret' },
    excludedPrefixes: ['HOST_', 'JINI_'], excludedKeys: ['DATABASE_URL'], excludedSuffixes: ['_ROOT_KEY'],
  }, { read: async ({ env }) => {
    expect(env).toEqual({ HOME: '/operator', PATH: '/bin' });
    return { ...env, ANTHROPIC_API_KEY: 'operator-key', SSH_AUTH_SOCK: '/operator/ssh', HTTPS_PROXY: 'proxy',
      CODEX_HOME: '/operator/codex', HOST_INTEGRATIONS_ROOT_KEY: 'profile-secret', JINI_DAEMON_TOKEN: 'profile-token', DATABASE_URL: 'profile-db', OTHER_ROOT_KEY: 'private' };
  } });
  expect(result).toEqual({ HOME: '/operator', PATH: '/bin', ANTHROPIC_API_KEY: 'operator-key', SSH_AUTH_SOCK: '/operator/ssh', HTTPS_PROXY: 'proxy', CODEX_HOME: '/operator/codex' });
});

it('never exposes shell profile output through a failed environment read', async () => {
  await expect(readLoginShellEnvironment({ baseEnv: {}, excludedPrefixes: [], excludedKeys: [] }, {
    read: async () => { throw new Error('profile printed a secret'); },
  })).rejects.toThrow('Login shell environment unavailable');
});

describe('readLoginShellEnvironment default reader', () => {
  const posix = (stdout: string, calls: unknown[] = [], shell: string | null = '/bin/zsh'): LoginShellPorts => ({
    platform: 'linux', userShell: () => shell,
    runCommand: async (request) => { calls.push(request); return { stdout }; },
  });

  it('runs the account login shell with only bootstrap keys and keeps well-formed env -0 names', async () => {
    const calls: unknown[] = [];
    const result = await readLoginShellEnvironment({ baseEnv: { HOME: '/home/op', PATH: '/bin', SECRET_TOKEN: 'x' }, excludedPrefixes: [], excludedKeys: [] },
      { ports: posix('PATH=/usr/bin\0HOME=/home/op\0EQ=a=b\0=nameless\0bad-name=1\0noequals\0', calls) });
    expect(calls).toEqual([{ file: '/bin/zsh', args: ['-ilc', 'exec /usr/bin/env -0'], env: { HOME: '/home/op', PATH: '/bin' }, cwd: '/home/op' }]);
    expect(result).toEqual({ PATH: '/usr/bin', HOME: '/home/op', EQ: 'a=b' });
  });

  it.each([
    ['falls back to the baseline SHELL when the account has none', null, { SHELL: '/bin/fish' }, '/bin/fish'],
    ['falls back to /bin/sh when neither the account nor the baseline names a shell', '', {}, '/bin/sh'],
  ] as const)('%s', async (_name, accountShell, baseEnv, expectedShell) => {
    const calls: { file: string }[] = [];
    await readLoginShellEnvironment({ baseEnv, excludedPrefixes: [], excludedKeys: [] }, { ports: posix('', calls, accountShell) });
    expect(calls.map(call => call.file)).toEqual([expectedShell]);
  });

  it('on Windows reads the registry environment through PowerShell, layered over the baseline', async () => {
    const calls: { file: string; args: readonly string[]; cwd: string | undefined }[] = [];
    const ports: LoginShellPorts = { platform: 'win32', userShell: () => null,
      runCommand: async (request) => { calls.push(request); return { stdout: JSON.stringify({ Path: 'C:\\Tools', HOST_SECRET: 'x' }) }; } };
    const result = await readLoginShellEnvironment({ baseEnv: { USERPROFILE: 'C:\\Users\\op', ComSpec: 'cmd.exe' }, excludedPrefixes: ['host_'], excludedKeys: [] }, { ports });
    expect(calls[0]?.file).toBe('powershell.exe');
    expect(calls[0]?.args.slice(0, 3)).toEqual(['-NoLogo', '-NonInteractive', '-Command']);
    expect(calls[0]?.cwd).toBe('C:\\Users\\op');
    expect(result).toEqual({ USERPROFILE: 'C:\\Users\\op', ComSpec: 'cmd.exe', Path: 'C:\\Tools' });
  });

  it('on Windows imports the utility manifest before ConvertTo-Json and after machine-then-user collection, passing only bootstrap keys', async () => {
    const calls: { file: string; args: readonly string[]; env: Record<string, string>; cwd: string | undefined }[] = [];
    const ports: LoginShellPorts = { platform: 'win32', userShell: () => null,
      runCommand: async (request) => { calls.push(request); return { stdout: JSON.stringify({
        // Uppercase PATH on purpose: a registry `Path` beside the baseline `PATH` is the case-collision
        // question a separate correction still holds, so this test does not pin either answer.

        // That original hold is now resolved by the separate mixed-case regression below.
        USERPROFILE: 'C:\\Registry\\op', PATH: 'C:\\Tools', HOST_INTEGRATIONS_ROOT_KEY: 'root-secret', JINI_DAEMON_TOKEN: 'token', ComSpec: 'registry-cmd', Comspec: 'registry-variant',
      }) }; } };
    const result = await readLoginShellEnvironment({
      baseEnv: { USERPROFILE: 'C:\\Users\\op', ComSpec: 'cmd.exe', PATH: 'C:\\bin', PSModulePath: 'C:\\ambient\\modules', SECRET_TOKEN: 'secret' },
      excludedPrefixes: ['HOST_', 'JINI_'], excludedKeys: ['ComSpec'],
    }, { ports });
    const script = calls[0]?.args[3] ?? '';
    const collectAt = script.indexOf('GetEnvironmentVariables');
    const importAt = script.indexOf('Import-Module');
    const convertAt = script.indexOf('ConvertTo-Json');
    const machineAt = script.indexOf("'Machine'");
    const userAt = script.indexOf("'User'");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.file).toBe('powershell.exe');
    expect(script).toContain('Import-Module "$PSHOME\\Modules\\Microsoft.PowerShell.Utility\\Microsoft.PowerShell.Utility.psd1" -ErrorAction Stop');
    expect(script).not.toContain('PSModulePath');
    for (const at of [collectAt, importAt, convertAt, machineAt, userAt]) {
      expect(at).toBeGreaterThanOrEqual(0);
    }
    expect(collectAt).toBeLessThan(importAt);
    expect(importAt).toBeLessThan(convertAt);
    expect(machineAt).toBeLessThan(userAt);
    expect(Object.keys(result).some(key => key.toUpperCase() === 'COMSPEC')).toBe(false);
    expect(calls[0]?.env).toEqual({ USERPROFILE: 'C:\\Users\\op', ComSpec: 'cmd.exe', PATH: 'C:\\bin' });
    expect(calls[0]?.env.PSModulePath).toBeUndefined();
    expect(calls[0]?.env.SECRET_TOKEN).toBeUndefined();
    expect(result).toEqual({ USERPROFILE: 'C:\\Registry\\op', PATH: 'C:\\Tools' });
  });

  it('keeps a single Windows key with registry precedence across differently cased spellings', async () => {
    const baseEnv = Object.freeze({ PATH: 'C:\\bootstrap', ComSpec: 'cmd.exe' });
    const ports: LoginShellPorts = { platform: 'win32', userShell: () => null,
      runCommand: async ({ args, env }) => {
        expect(env).toEqual(baseEnv);
        expect(args[3]).toContain("$e['Path'].TrimEnd(';')+';'+$_.Value.TrimStart(';')");
        return { stdout: JSON.stringify({
          Path: 'C:\\machine;C:\\user', cOmSpEc: 'removed', Editor: 'first', EDITOR: 'last', AmbIent_TOKEN: 'hidden',
        }) };
      } };
    const result = await readLoginShellEnvironment({
      baseEnv, excludedKeys: ['COMSPEC'], excludedPrefixes: [], excludedSuffixes: ['_token'],
    }, { ports });
    expect(result).toEqual({ PATH: 'C:\\machine;C:\\user', Editor: 'last' });
    expect(baseEnv.PATH).toBe('C:\\bootstrap');
  });

  it('turns a command failure into the generic unavailable error', async () => {
    const ports: LoginShellPorts = { platform: 'linux', userShell: () => '/bin/sh', runCommand: async () => { throw new Error('profile leaked a value'); } };
    await expect(readLoginShellEnvironment({ baseEnv: {}, excludedPrefixes: [], excludedKeys: [] }, { ports }))
      .rejects.toThrow(new Error('Login shell environment unavailable'));
  });

  it('the Node host ports report this process and run a real bounded command with the given env and cwd', async () => {
    const ports = nodeLoginShellPorts();
    expect(ports.platform).toBe(process.platform);
    const shell = ports.userShell();
    expect(shell === null || typeof shell === 'string').toBe(true);
    const { stdout } = await ports.runCommand({ file: process.execPath, args: ['-e', 'process.stdout.write(process.env.PROBE + "|" + process.cwd())'],
      env: { PROBE: 'value' }, cwd: tmpdir() });
    expect(stdout).toBe(`value|${realpathSync(tmpdir())}`);
  });
});

describe.runIf(process.platform === 'win32')('readLoginShellEnvironment on the real Windows host', () => {
  it('reads the real registry environment within the child timeout and drops excluded host names', async () => {
    const result = await readLoginShellEnvironment({ baseEnv: process.env, excludedPrefixes: [], excludedKeys: ['ComSpec'] },
      { ports: nodeLoginShellPorts() });
    const keys = new Set(Object.keys(result).map(key => key.toUpperCase()));
    expect(keys.has('SYSTEMROOT')).toBe(true);
    expect(keys.has('COMSPEC')).toBe(false);
    expect(keys.has('OS') || keys.has('PROCESSOR_ARCHITECTURE')).toBe(true);
  }, 15_000);
});

it('keeps login failures for fallback diagnostics without quoting profile output', async () => {
  const { thrownStack } = await import('@jini-ai/core/redaction');
  const cause = Object.assign(new Error('private shell output'), { code: 'EIO' });
  const result = readLoginShellEnvironment({ baseEnv: {}, excludedPrefixes: [], excludedKeys: [] }, {
    read: async () => { throw cause; },
  });
  await expect(result).rejects.toHaveProperty('cause', cause);
  const error = await result.catch(error => error);
  expect(thrownStack({ error })).not.toContain('private shell output');
});
