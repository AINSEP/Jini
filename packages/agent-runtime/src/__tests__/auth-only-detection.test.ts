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
      'printf "%s\\n" "$*" >> "$PROBE_CALLS"',
      'case "$*" in',
      '  "auth list") printf "Accounts\\n"; printf "Work Account\\n" >&2; exit 3 ;;',
      '  "auth overflow") head -c 1100000 /dev/zero; exit 3 ;;',
      '  *) exit 127 ;;',
      'esac',
    ].join('\n'));
    await chmod(executable, 0o755);
    const state = createAgentRuntimeState({});
    const classify = vi.fn<NonNullable<AuthOnlyDiscoveryOptions['classify']>>(() => ({
      status: 'ok',
    }));
    const options = {
      state, env: { HOME: root, PATH: '/usr/bin:/bin', PROBE_CALLS: calls },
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
