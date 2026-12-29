import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { detectAgents, detectAgentsStream, type AuthOnlyDiscoveryOptions } from '../detection.js';
import { createAgentRuntimeState } from '../runtime-state.js';

it.skipIf(process.platform === 'win32')('inventories by executable presence and classifies both streams on numeric auth exits', async () => {
  const root = await mkdtemp(join(tmpdir(), 'auth-only-detection-'));
  try {
    const executable = join(root, 'opencode');
    const calls = join(root, 'calls');
    await writeFile(executable, [
      '#!/bin/sh',
      'printf "%s\\n" "$*" >> "${0%/*}/calls"',
      'case "$*" in',
      '  "auth list") printf "Accounts\\n"; printf "Work Account\\n" >&2; exit 3 ;;',
      '  "auth overflow") printf "%01100000d" 0; exit 3 ;;',
      '  *) exit 127 ;;',
      'esac',
    ].join('\n'));
    await chmod(executable, 0o755);
    const state = createAgentRuntimeState({});
    const classify = vi.fn<NonNullable<AuthOnlyDiscoveryOptions['classify']>>(() => ({
      status: 'ok',
    }));
    const options = {
      state, env: { HOME: root, PATH: '/usr/bin:/bin' },
      configuredEnvByAgent: { opencode: { OPENCODE_BIN: executable } },
    };
    const selection = { agentIds: ['opencode'] };
    const authOnly = { argsByAgent: { opencode: ['auth', 'list'] }, classify };

    expect(await detectAgents(selection, options)).toMatchObject([{ available: false }]);
    expect(await detectAgents(selection, { ...options, authOnly })).toMatchObject([
      { id: 'opencode', available: true, path: executable, version: null, models: [], authStatus: 'ok' },
    ]);
    expect(classify).toHaveBeenCalledExactlyOnceWith({
      agentId: 'opencode', stdout: 'Accounts\n', stderr: 'Work Account\n', exitCode: 3,
    });

    const stream = detectAgentsStream(selection, {
      ...options, authOnly: { ...authOnly, argsByAgent: { opencode: ['auth', 'overflow'] } },
    });
    const streamed = await stream.next();
    expect(await stream.next()).toEqual({ done: true, value: undefined });
    expect(streamed).toMatchObject({ value: { available: true, authStatus: 'unknown' }, done: false });
    expect(classify).toHaveBeenCalledTimes(1);
    expect(await readFile(calls, 'utf8')).toBe('--version\nauth list\nauth overflow\n');

    await rm(executable);
    expect(await detectAgents(selection, { ...options, authOnly })).toMatchObject([{ available: false }]);
    expect(await readFile(calls, 'utf8')).toBe('--version\nauth list\nauth overflow\n');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function withAuthExecutable(script: string, test: (options: Parameters<typeof detectAgents>[1]) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'auth-probe-options-'));
  try {
    const executable = join(root, 'opencode');
    await writeFile(executable, '#!/bin/sh\n' + script, { mode: 0o755 });
    await test({
      state: createAgentRuntimeState({}),
      env: { HOME: root, PATH: '/usr/bin:/bin' },
      configuredEnvByAgent: { opencode: { OPENCODE_BIN: executable } },
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

it.skipIf(process.platform === 'win32')('applies the host capture limit independently to stdout and stderr', async () => {
  const script = [
    'case "$1" in',
    '  stdout) printf "%064001d" 0 ;;',
    '  stderr) printf "%064001d" 0 >&2 ;;',
    '  both) printf "%064000d" 0; printf "%064000d" 0 >&2 ;;',
    'esac',
  ].join('\n');
  await withAuthExecutable(script, async options => {
    const selection = { agentIds: ['opencode'] };
    const classify = vi.fn<NonNullable<AuthOnlyDiscoveryOptions['classify']>>(() => ({ status: 'ok' }));
    const authOnly = { classify, maxBuffer: 64_000 };
    const scan = (probe: string) => ({ ...options, authOnly: { ...authOnly, argsByAgent: { opencode: [probe] } } });
    expect(await detectAgents(selection, scan('stdout'))).toMatchObject([{ authStatus: 'unknown' }]);
    const rows = [];
    for await (const row of detectAgentsStream(selection, scan('stderr'))) rows.push(row);
    expect(rows).toMatchObject([{ authStatus: 'unknown' }]);
    expect(classify).not.toHaveBeenCalled();
    expect(await detectAgents(selection, scan('both'))).toMatchObject([{ authStatus: 'ok' }]);
    expect(classify).toHaveBeenCalledExactlyOnceWith({
      agentId: 'opencode', stdout: '0'.repeat(64_000), stderr: '0'.repeat(64_000), exitCode: 0,
    });
  });
});

it.skipIf(process.platform === 'win32')('can report unknown for a terminated probe even when partial output looks unauthenticated', async () => {
  await withAuthExecutable('printf "not logged in\\n" >&2\nkill -TERM "$$"\n', async options => {
    const selection = { agentIds: ['opencode'] };
    const authOnly = { argsByAgent: { opencode: ['auth'] } };
    expect(await detectAgents(selection, { ...options, authOnly })).toMatchObject([{ authStatus: 'missing' }]);
    const stream = detectAgentsStream(selection, { ...options, authOnly: { ...authOnly, unknownOnNoExitCode: true } });
    expect(await stream.next()).toMatchObject({ done: false, value: { available: true, authStatus: 'unknown' } });
    expect(await stream.next()).toEqual({ done: true, value: undefined });
  });
});

it.skipIf(process.platform === 'win32')('sends the configured signal when an auth-only probe times out', async () => {
  await withAuthExecutable([
    'trap \'printf terminated > "$HOME/termination"; exit 0\' TERM',
    'while :; do sleep 0.01; done',
  ].join('\n'), async options => {
    const authOnly = { argsByAgent: { opencode: ['status'] }, direct: true, timeoutMs: 300, killSignal: 'SIGTERM' } satisfies AuthOnlyDiscoveryOptions;
    await detectAgents({ agentIds: ['opencode'] }, { ...options, authOnly });
    await expect(readFile(join(options!.env!.HOME!, 'termination'), 'utf8')).resolves.toBe('terminated');
  });
}, 8000);

it.skipIf(process.platform === 'win32')('keeps the pipes open while a timed-out probe handles the signal', async () => {
  await withAuthExecutable([
    // A shell reports a stopped helper on stderr before its trap runs; a closed pipe would end it there.
    'trap \'sleep 0.1; printf "stopping\\n" >&2; printf terminated > "$HOME/termination"; exit 0\' TERM',
    'while :; do sleep 0.01; done',
  ].join('\n'), async options => {
    const authOnly = { argsByAgent: { opencode: ['status'] }, direct: true, timeoutMs: 1000, killSignal: 'SIGTERM' } satisfies AuthOnlyDiscoveryOptions;
    await detectAgents({ agentIds: ['opencode'] }, { ...options, authOnly });
    await expect(readFile(join(options!.env!.HOME!, 'termination'), 'utf8')).resolves.toBe('terminated');
  });
}, 8000);
