import { promises as fs } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { claudeFilesystemAdapter, type ClaudeFilesystemRunInput } from '../claude/filesystem.js';

// The scratch paths here are synthetic. Record the ownership request before handing the path to the CLI.
const record = vi.hoisted(() => vi.fn(async ({ directory }: { directory: string }) => directory));
vi.mock('@jini-ai/platform/process', () => ({ recordLaunchTempOwner: record }));

function withPlatform(platform: NodeJS.Platform): () => void {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { ...original, value: platform });
  return () => { Object.defineProperty(process, 'platform', original); };
}

/** Stand-ins for the two filesystem calls, as a Windows host with this profile would answer them. */
function windowsHost({ redirected = false } = {}) {
  const restore = withPlatform('win32');
  vi.stubEnv('HOME', 'C:\\Users\\owner');
  vi.stubEnv('USERPROFILE', 'C:\\Users\\owner');
  const allocate = vi.spyOn(fs, 'mkdtemp').mockImplementation(async prefix => `${String(prefix)}Abc123`);
  const canonical = vi.spyOn(fs, 'realpath').mockImplementation(async path =>
    redirected && String(path).endsWith('Abc123') ? 'D:\\shared\\jini-Abc123' : String(path));
  return { allocate, restore: () => { allocate.mockRestore(); canonical.mockRestore(); vi.unstubAllEnvs(); restore(); } };
}

it('registers and canonicalizes scratch on Unix', async () => {
  const restore = withPlatform('linux');
  const allocate = vi.spyOn(fs, 'mkdtemp').mockResolvedValue('/var/tmp/jini-unit');
  const canonical = vi.spyOn(fs, 'realpath').mockResolvedValue('/canonical/jini-unit');
  try {
    const input: ClaudeFilesystemRunInput = {};
    const spawnEnv: NodeJS.ProcessEnv = { CLAUDE_CODE_TMPDIR: '/old' };
    const runtimeTemps: string[] = [];
    await claudeFilesystemAdapter.prepare({ input, spawnEnv, runtimeTemps });
    expect(allocate.mock.calls).toEqual([['/var/tmp/jini-']]);
    expect(canonical.mock.calls).toEqual([['/var/tmp/jini-unit']]);
    expect(record).toHaveBeenCalledWith({ directory: '/var/tmp/jini-unit' });
    expect(runtimeTemps).toEqual(['/var/tmp/jini-unit']);
    expect(input.filesystemRuntimeTempBase).toBe('/canonical/jini-unit');
    expect(spawnEnv.CLAUDE_CODE_TMPDIR).toBe('/canonical/jini-unit');
  } finally {
    allocate.mockRestore();
    canonical.mockRestore();
    restore();
  }
});

it('creates Windows scratch inside the user profile and registers it for cleanup', async () => {
  const host = windowsHost();
  try {
    const input: ClaudeFilesystemRunInput = {};
    const spawnEnv: NodeJS.ProcessEnv = { TEMP: 'C:\\Windows\\Temp', CLAUDE_CODE_TMPDIR: 'old' };
    const runtimeTemps: string[] = [];
    await claudeFilesystemAdapter.prepare({ input, spawnEnv, runtimeTemps });
    const expected = 'C:\\Users\\owner\\AppData\\Local\\Temp\\jini-Abc123';
    expect(record).toHaveBeenCalledWith({ directory: expected });
    expect(runtimeTemps).toEqual([expected]);
    expect(input.filesystemRuntimeTempBase).toBe(expected);
    expect(spawnEnv.CLAUDE_CODE_TMPDIR).toBe(expected);
  } finally { host.restore(); }
});

it('refuses Windows scratch that a junction moved out of the profile', async () => {
  const host = windowsHost({ redirected: true });
  try {
    const input: ClaudeFilesystemRunInput = {};
    const spawnEnv: NodeJS.ProcessEnv = {};
    const runtimeTemps: string[] = [];
    await expect(claudeFilesystemAdapter.prepare({ input, spawnEnv, runtimeTemps })).rejects.toThrow('inside the user profile');
    expect(runtimeTemps).toHaveLength(1);
    expect(input).toEqual({});
    expect(spawnEnv).toEqual({});
  } finally { host.restore(); }
});

it('keeps a just-allocated scratch directory registered for cleanup when canonicalization fails', async () => {
  const restore = withPlatform('linux');
  const failure = new Error('cannot resolve private scratch');
  const allocate = vi.spyOn(fs, 'mkdtemp').mockResolvedValue('/var/tmp/jini-owned');
  const canonical = vi.spyOn(fs, 'realpath').mockRejectedValue(failure);
  try {
    const input: ClaudeFilesystemRunInput = {};
    const spawnEnv: NodeJS.ProcessEnv = {};
    const runtimeTemps: string[] = [];
    await expect(claudeFilesystemAdapter.prepare({ input, spawnEnv, runtimeTemps })).rejects.toBe(failure);
    expect(runtimeTemps).toEqual(['/var/tmp/jini-owned']);
    expect(spawnEnv).toEqual({});
  } finally {
    allocate.mockRestore();
    canonical.mockRestore();
    restore();
  }
});

it('applies the validated runtime paths and settings while overriding the login auto-memory flag', () => {
  const input: ClaudeFilesystemRunInput = { filesystemRoot: '/workspace', settings: '{"old":true}' };
  const spawnEnv = { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '0', PATH: '/tools' };
  const runtimePaths = vi.fn(() => ['/agent/runner']);
  const settings = vi.fn(({ options }: { options: ClaudeFilesystemRunInput }) => JSON.stringify({
    root: options.filesystemRoot, paths: options.filesystemRuntimeReadPaths,
  }));
  claudeFilesystemAdapter.supported({ input, launchPath: '/agent/claude', spawnEnv }, { filesystem: { runtimePaths, settings } });
  expect(runtimePaths.mock.calls).toEqual([[{ launchPath: '/agent/claude' }]]);
  expect(input).toEqual({
    filesystemRoot: '/workspace', filesystemRuntimeReadPaths: ['/agent/runner'],
    settings: '{"root":"/workspace","paths":["/agent/runner"]}',
  });
  expect(spawnEnv).toEqual({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', PATH: '/tools' });
});

it('removes user and project setting sources even on an unconfined fallback', () => {
  const input: ClaudeFilesystemRunInput = { settingSources: ['user', 'project'], model: 'chosen' };
  claudeFilesystemAdapter.unsupported({ input });
  expect(input).toEqual({ settingSources: [], model: 'chosen' });
});
