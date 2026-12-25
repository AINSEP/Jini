import { describe, expect, it, vi, beforeEach } from 'vitest';

const mockState = vi.hoisted(() => ({
  calls: [] as { file: string; args: string[] }[],
  responses: new Map<string, { stdout?: string; stderr?: string; error?: Error }>(),
}));

vi.mock('node:child_process', () => ({
  execFile: (
    file: string,
    args: string[],
    _options: unknown,
    cb: (err: Error | null, result?: { stdout: string; stderr: string }) => void,
  ) => {
    mockState.calls.push({ file, args });
    const response = mockState.responses.get(file);
    if (!response || response.error) {
      cb(response?.error ?? Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
      return;
    }
    cb(null, { stdout: response.stdout ?? '', stderr: response.stderr ?? '' });
  },
}));

import { ensureAgentCapabilities } from '../detection.js';
import { agentCapabilities, createAgentRuntimeState } from '../runtime-state.js';
import type { CapabilityProbeFailure } from '../capability-probe-failure.js';
import type { RuntimeCapabilityMap } from '@jini-ai/core/contracts/agents';
import { getAgentDef } from '../registry.js';

const CLAUDE_HELP = 'Usage: claude [options]\n  --include-partial-messages\n  --add-dir <dirs...>\n  --effort <level>\n  --append-system-prompt <prompt>\n';

describe('ensureAgentCapabilities — fills the capability gate on the run path, not only in detectAgents', () => {
  beforeEach(() => {
    agentCapabilities.clear();
    mockState.calls.length = 0;
    mockState.responses.clear();
  });

  it('probes `claude -p --help` once, and buildArgs then streams partial messages and passes --effort', async () => {
    const def = getAgentDef({ id: 'claude' })!;
    mockState.responses.set('/fake/bin/claude-a', { stdout: CLAUDE_HELP });

    const before = def.buildArgs({ prompt: '', imagePaths: [] }, { extraAllowedDirs: [], options: { reasoning: 'high' }, runtimeContext: {} });
    expect(before).not.toContain('--include-partial-messages');

    await Promise.all([
      ensureAgentCapabilities({ def: def, launchPath: '/fake/bin/claude-a', env: {} }),
      ensureAgentCapabilities({ def: def, launchPath: '/fake/bin/claude-a', env: {} }),
    ]);
    await ensureAgentCapabilities({ def: def, launchPath: '/fake/bin/claude-a', env: {} });

    expect(mockState.calls).toEqual([{ file: '/fake/bin/claude-a', args: ['-p', '--help'] }]);
    expect(agentCapabilities.get('claude')).toEqual({
      partialMessages: true,
      addDir: true,
      effort: true,
      appendSystemPrompt: true,
      settingSources: false,
      // The fixture help predates `--chrome`, so the probe records it as absent.
      chrome: false,
      sessionName: false,
      replayUserMessages: false,
    });
    const after = def.buildArgs({ prompt: '', imagePaths: [] }, { extraAllowedDirs: [], options: { reasoning: 'high' }, runtimeContext: {} });
    expect(after).toContain('--include-partial-messages');
    expect(after.slice(after.indexOf('--effort'), after.indexOf('--effort') + 2)).toEqual(['--effort', 'high']);
  });

  it('keeps an existing detectAgents result and spawns nothing', async () => {
    const def = getAgentDef({ id: 'claude' })!;
    agentCapabilities.set('claude', { partialMessages: false });
    await ensureAgentCapabilities({ def: def, launchPath: '/fake/bin/claude-b', env: {} });
    expect(mockState.calls).toEqual([]);
    expect(agentCapabilities.get('claude')).toEqual({ partialMessages: false });
  });

  it('records denied flags when the probe fails so overlay delivery can fall back, without re-probing', async () => {
    const def = getAgentDef({ id: 'claude' })!;
    mockState.responses.set('/fake/bin/claude-c', { error: new Error('boom') });
    await ensureAgentCapabilities({ def: def, launchPath: '/fake/bin/claude-c', env: {} });
    await ensureAgentCapabilities({ def: def, launchPath: '/fake/bin/claude-c', env: {} });
    expect(mockState.calls).toHaveLength(1);
    expect(agentCapabilities.get('claude')).toEqual({ partialMessages: false, addDir: false, effort: false, appendSystemPrompt: false, settingSources: false, chrome: false,
      sessionName: false, replayUserMessages: false });
    expect(def.buildArgs({ prompt: '', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: {} })).not.toContain('--include-partial-messages');
  });

  it('is a no-op for a def with no help probe', async () => {
    const { helpArgs: _h, capabilityFlags: _c, ...rest } = getAgentDef({ id: 'claude' })!;
    const def = { ...rest, id: 'no-probe' };
    await ensureAgentCapabilities({ def: def, launchPath: '/fake/bin/x', env: {} });
    expect(mockState.calls).toEqual([]);
  });
});

describe('help flag matching', () => {
  beforeEach(() => agentCapabilities.clear());

  it.each([
    ['      --auto            approve everything', true],
    ['      --auto=<mode>', true],
    ['      --auto, -a', true],
    ['      --auto-something  other', false],
  ])('reads %j as --auto offered: %s', async (help, offered) => {
    const launchPath = `/fake/bin/opencode-${help.trim()}`;
    mockState.responses.set(launchPath, { stdout: help });
    await ensureAgentCapabilities({ def: getAgentDef({ id: 'opencode' })!, launchPath, env: {} });
    expect(agentCapabilities.get('opencode')?.autoApprove).toBe(offered);
  });
});

describe('help printed to stderr', () => {
  beforeEach(() => agentCapabilities.clear());

  const OPENCODE_HELP = 'opencode run\n      --auto            approve everything\n';

  async function probed(launchPath: string, response: { stdout?: string; stderr?: string; error?: Error }) {
    mockState.responses.set(launchPath, response);
    await ensureAgentCapabilities({ def: getAgentDef({ id: 'opencode' })!, launchPath, env: {} });
    return agentCapabilities.get('opencode');
  }

  it.each(['', ' \n'])('is read when stdout is %j', async (stdout) => {
    const caps = await probed(`/fake/bin/opencode-stderr-${stdout.length}`, { stdout, stderr: OPENCODE_HELP });
    expect(caps).toEqual({ skipPermissions: false, autoApprove: true });
  });

  it('is ignored when stdout has text, so a warning there cannot name a flag', async () => {
    const caps = await probed('/fake/bin/opencode-warning', { stdout: 'opencode run\n', stderr: 'warning: --auto is deprecated\n' });
    expect(caps).toEqual({ skipPermissions: false, autoApprove: false });
  });

  it('leaves every flag off when both streams are blank', async () => {
    const caps = await probed('/fake/bin/opencode-silent', { stdout: '\n', stderr: '' });
    expect(caps).toEqual({ skipPermissions: false, autoApprove: false });
  });

  it('is not read from a failed probe that names the flag', async () => {
    const error = Object.assign(new Error('Command failed'), { code: 2, stderr: "error: unknown option '--auto'\n" });
    const caps = await probed('/fake/bin/opencode-unknown-option', { error });
    expect(caps).toEqual({ skipPermissions: false, autoApprove: false });
  });

  it('adds no approval flag to a restricted OpenCode run', async () => {
    await probed('/fake/bin/opencode-restricted', { stderr: OPENCODE_HELP });
    const def = getAgentDef({ id: 'opencode' })!;
    const args = (permissionMode?: 'restricted') => def.buildArgs({ prompt: '', imagePaths: [] },
      { extraAllowedDirs: [], options: permissionMode ? { permissionMode } : {}, runtimeContext: {} });
    expect(args()).toContain('--auto');
    expect(args('restricted')).not.toContain('--auto');
    expect(args('restricted')).not.toContain('--dangerously-skip-permissions');
  });
});

describe('agy --no-server', () => {
  beforeEach(() => agentCapabilities.clear());

  it.each([
    ['supported', '  --no-server   Run with an embedded language server\n', true],
    ['unknown', '  --server      Attach to the shared server\n', false],
  ])('is %s: passed only when --help lists it', async (name, help, passed) => {
    const launchPath = `/fake/bin/agy-${name}`;
    const def = getAgentDef({ id: 'antigravity' })!;
    const args = () => def.buildArgs({ prompt: 'hello', imagePaths: [] }, { extraAllowedDirs: [], options: {}, runtimeContext: {} });
    expect(args()).not.toContain('--no-server');
    // agy prints its help to stderr.
    mockState.responses.set(launchPath, { stderr: help });
    await ensureAgentCapabilities({ def, launchPath, env: {} });
    expect(mockState.calls.filter((call) => call.file === launchPath)).toEqual([{ file: launchPath, args: ['--help'] }]);
    expect(args().includes('--no-server')).toBe(passed);
    expect(args().slice(-2)).toEqual(['-p', 'hello']);
  });
});

describe('a failed help probe', () => {
  const def = getAgentDef({ id: 'claude' })!;
  const timedOut = Object.assign(new Error('Command failed'), { killed: true, signal: 'SIGKILL', stderr: '' });
  const exited = Object.assign(new Error('Command failed'), { code: 2, stderr: 'rejected made-up-credential-value\nsecond line' });
  const flags = { partialMessages: true, addDir: false };

  function setup() {
    const clock = { now: 0 };
    const failures: CapabilityProbeFailure[] = [];
    const state = createAgentRuntimeState({});
    state.onCapabilityProbeFailure = failure => failures.push(failure);
    const probe = vi.fn<() => Promise<RuntimeCapabilityMap>>();
    const run = () => ensureAgentCapabilities(
      { def, launchPath: '/fake/bin/claude', env: { EXAMPLE_API_KEY: 'made-up-credential-value' } },
      { state, probe, now: () => clock.now },
    );
    return { clock, failures, state, probe, run };
  }

  it('is probed again by a later run, after a delay that doubles, and reported once per probe', async () => {
    const { clock, failures, state, probe, run } = setup();
    probe.mockRejectedValueOnce(timedOut).mockRejectedValueOnce(exited).mockResolvedValue(flags);

    await Promise.all([run(), run()]);
    expect(state.capabilities.get('claude')?.partialMessages).toBe(false);
    clock.now = 4_999;
    await run();
    expect(probe).toHaveBeenCalledTimes(1);
    clock.now = 5_000;
    await Promise.all([run(), run()]);
    expect(probe).toHaveBeenCalledTimes(2);
    clock.now = 14_999;
    await run();
    expect(probe).toHaveBeenCalledTimes(2);
    clock.now = 15_000;
    await run();
    expect(state.capabilities.get('claude')).toEqual(flags);
    // A flag the CLI does not list is a read, not a failure, so it stays cached.
    clock.now = 3_600_000;
    await run();
    expect(probe).toHaveBeenCalledTimes(3);
    expect(failures).toEqual([
      { agentId: 'claude', reason: 'timeout', detail: 'signal SIGKILL', retryAfterMs: 5_000 },
      { agentId: 'claude', reason: 'exit', exitCode: 2, detail: expect.not.stringContaining('made-up-credential-value'), retryAfterMs: 10_000 },
    ]);
  });

  it('does not replace flags that detection read in the meantime', async () => {
    const { state, probe, run } = setup();
    let fail: (error: Error) => void = () => {};
    probe.mockReturnValue(new Promise((_resolve, reject) => { fail = reject; }));
    const pending = run();
    state.capabilities.set('claude', flags);
    fail(timedOut);
    await pending;
    await run();
    expect(state.capabilities.get('claude')).toEqual(flags);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('is retried at once, unreported, when a caller cancelled it', async () => {
    const { failures, state, probe, run } = setup();
    probe.mockRejectedValueOnce(Object.assign(new Error('aborted'), { name: 'AbortError' })).mockResolvedValue(flags);
    await run();
    await run();
    expect(state.capabilities.get('claude')).toEqual(flags);
    expect(failures).toEqual([]);
  });
});
