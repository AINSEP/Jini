import { nodeSpawnPort } from '@jini-ai/node-adapters/process';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stopLaunchedChild } from '@jini-ai/platform/process';
import { buildAgentBuildArgsOptions } from '../launch-arguments.js';
import { computeChildEnv, computeRuntimeContext } from '../launch-configuration.js';
import { spawnAgentChildProcess } from '../launch-child.js';
import { isStdinDrivenFormat } from '../launch-dispatch.js';
import { resolveRunEnv } from '../launch-admission.js';
import { applyAgentTranslationSideEffects, extractUsageTokens } from '../event-translation.js';
import { describe, expect, it, vi } from 'vitest';
import { type McpBridgeDelivery } from '../index.js';
import { boundEnvContent, boundMcpHome } from './runtime-fixture.js';

// Pure/near-pure helpers extracted from `translateUsagePayload`, `wireAcpLifecycle`, and `run()`
// during the complexity refactor that brought `run()` from cyclomatic 63 / cognitive 49 down to the
// ≤10 gate. `agent-executor.test.ts`'s existing 246 characterization tests already exercise these
// paths end-to-end through `executor.run()`; these tests instead pin each extracted decision
// directly against its own inputs, including edge cases (null vs. undefined, empty collections,
// mismatched mcpBridge kinds) that are awkward to provoke through a full spawn.

describe('extractUsageTokens', () => {
  it('returns undefined for an undefined usage object', () => {
    expect(extractUsageTokens({ rawUsage: undefined })).toBeUndefined();
  });

  it('returns undefined when neither token count is present', () => {
    expect(extractUsageTokens({ rawUsage: {} })).toBeUndefined();
  });

  it('returns undefined when both token fields are non-numeric', () => {
    expect(extractUsageTokens({ rawUsage: { input_tokens: 'seven', output_tokens: null } })).toBeUndefined();
  });

  it('includes only input_tokens when only it is present', () => {
    expect(extractUsageTokens({ rawUsage: { input_tokens: 7 } })).toEqual({ input_tokens: 7 });
  });

  it('includes only output_tokens when only it is present', () => {
    expect(extractUsageTokens({ rawUsage: { output_tokens: 4 } })).toEqual({ output_tokens: 4 });
  });

  it('includes both when both are present', () => {
    expect(extractUsageTokens({ rawUsage: { input_tokens: 7, output_tokens: 4 } })).toEqual({ input_tokens: 7, output_tokens: 4 });
  });

  it('tolerates zero as a real value, not a falsy-omit', () => {
    expect(extractUsageTokens({ rawUsage: { input_tokens: 0 } })).toEqual({ input_tokens: 0 });
  });
});

describe('applyAgentTranslationSideEffects', () => {
  it('reports a captured sessionId when present', () => {
    const onSessionId = vi.fn();
    applyAgentTranslationSideEffects({ payload: { type: 'status', label: 'x' }, sessionId: 'sess-1', sink: { onSessionId, onToolCall: vi.fn(), onUserVisibleOutput: vi.fn() } }
    );
    expect(onSessionId).toHaveBeenCalledWith({ sessionId: 'sess-1' });
  });

  it('does not call onSessionId when sessionId is undefined', () => {
    const onSessionId = vi.fn();
    applyAgentTranslationSideEffects({ payload: { type: 'status', label: 'x' }, sessionId: undefined, sink: { onSessionId, onToolCall: vi.fn(), onUserVisibleOutput: vi.fn() } }
    );
    expect(onSessionId).not.toHaveBeenCalled();
  });

  it('reports a tool call for a tool_use payload', () => {
    const onToolCall = vi.fn();
    const onUserVisibleOutput = vi.fn();
    applyAgentTranslationSideEffects({ payload: { type: 'tool_use', id: 'c1', name: 'Bash', input: null }, sessionId: undefined, sink: { onSessionId: vi.fn(), onToolCall, onUserVisibleOutput } }
    );
    expect(onToolCall).toHaveBeenCalledTimes(1);
    expect(onToolCall).toHaveBeenCalledWith({ toolUse: { type: 'tool_use', id: 'c1', name: 'Bash', input: null } });
    expect(onUserVisibleOutput).not.toHaveBeenCalled();
  });

  it('reports user-visible output for a non-empty text_delta', () => {
    const onUserVisibleOutput = vi.fn();
    applyAgentTranslationSideEffects({ payload: { type: 'text_delta', delta: 'hi' }, sessionId: undefined, sink: { onSessionId: vi.fn(), onToolCall: vi.fn(), onUserVisibleOutput } }
    );
    expect(onUserVisibleOutput).toHaveBeenCalledTimes(1);
  });

  it('reports user-visible output for a non-empty thinking_delta', () => {
    const onUserVisibleOutput = vi.fn();
    applyAgentTranslationSideEffects({ payload: { type: 'thinking_delta', delta: 'hmm' }, sessionId: undefined, sink: { onSessionId: vi.fn(), onToolCall: vi.fn(), onUserVisibleOutput } }
    );
    expect(onUserVisibleOutput).toHaveBeenCalledTimes(1);
  });

  it('does not report user-visible output for an empty text_delta', () => {
    const onUserVisibleOutput = vi.fn();
    applyAgentTranslationSideEffects({ payload: { type: 'text_delta', delta: '' }, sessionId: undefined, sink: { onSessionId: vi.fn(), onToolCall: vi.fn(), onUserVisibleOutput } }
    );
    expect(onUserVisibleOutput).not.toHaveBeenCalled();
  });

  it('does not report a tool call or user-visible output for an unrelated payload type', () => {
    const onToolCall = vi.fn();
    const onUserVisibleOutput = vi.fn();
    applyAgentTranslationSideEffects({ payload: { type: 'thinking_start' }, sessionId: undefined, sink: { onSessionId: vi.fn(), onToolCall, onUserVisibleOutput } }
    );
    expect(onToolCall).not.toHaveBeenCalled();
    expect(onUserVisibleOutput).not.toHaveBeenCalled();
  });
});

describe('resolveRunEnv', () => {
  it('uses the caller-supplied env escape hatch verbatim when present', () => {
    const env = resolveRunEnv({ input: { env: { PATH: '/bin', SECRET: 'x' } }, hostEnv: { HOME: '/root' } });
    expect(env).toEqual({ PATH: '/bin', SECRET: 'x' });
  });

  it('drops undefined-valued entries from the caller-supplied env', () => {
    const env = resolveRunEnv({ input: { env: { PATH: '/bin', GONE: undefined } }, hostEnv: {} });
    expect(env).toEqual({ PATH: '/bin' });
  });

  it('falls back to the baseline allowlist plus credentialEnv when env is omitted', () => {
    const env = resolveRunEnv({ input: { credentialEnv: { ANTHROPIC_API_KEY: 'sk-1' } }, hostEnv: { PATH: '/bin', HOME: '/root', UNRELATED: 'x' } });
    expect(env).toEqual({ PATH: '/bin', HOME: '/root', ANTHROPIC_API_KEY: 'sk-1' });
  });

  it('never leaks a host env var outside the baseline allowlist when env is omitted', () => {
    const env = resolveRunEnv({ input: {}, hostEnv: { PATH: '/bin', SECRET_TOKEN: 'leak-me' } });
    expect(env).not.toHaveProperty('SECRET_TOKEN');
  });
});

describe('computeChildEnv', () => {
  const spawnEnv = { PATH: '/bin' };

  it('returns spawnEnv unchanged when mcpBridge is null', () => {
    expect(computeChildEnv({ spawnEnv: spawnEnv, mcpBridge: null })).toBe(spawnEnv);
  });

  it("returns spawnEnv unchanged when mcpBridge's kind is not 'env-content'", () => {
    const bridge: McpBridgeDelivery = { kind: 'acp-merge', mcpServers: [] };
    expect(computeChildEnv({ spawnEnv: spawnEnv, mcpBridge: bridge })).toBe(spawnEnv);
  });

  it("merges the serialized config into the named env var for an 'env-content' bridge", () => {
    const bridge: McpBridgeDelivery = {
      kind: 'env-content',
      envVarName: 'OPENCODE_CONFIG_CONTENT',
      serverEntry: { command: 'jini-mcp', args: [], env: { JINI_RUN_ID: 'r1', JINI_DAEMON_URL: 'http://x' } },
    };
    const result = computeChildEnv({ spawnEnv: spawnEnv, mcpBridge: bridge }, boundEnvContent({ externalMcpInjection: 'opencode-env-content' }));
    expect(result.PATH).toBe('/bin');
    expect(result.OPENCODE_CONFIG_CONTENT).toBeDefined();
    const parsed = JSON.parse(result.OPENCODE_CONFIG_CONTENT!);
    expect(parsed.mcp.jini.command).toEqual(['jini-mcp']);
  });

  it('does not mutate the input spawnEnv object', () => {
    const bridge: McpBridgeDelivery = {
      kind: 'env-content',
      envVarName: 'OPENCODE_CONFIG_CONTENT',
      serverEntry: { command: 'jini-mcp', args: [], env: { JINI_RUN_ID: 'r1', JINI_DAEMON_URL: 'http://x' } },
    };
    const before = { ...spawnEnv };
    computeChildEnv({ spawnEnv: spawnEnv, mcpBridge: bridge }, boundEnvContent({ externalMcpInjection: 'opencode-env-content' }));
    expect(spawnEnv).toEqual(before);
  });

  // A binding bug must stop the run before spawn: a CLI started without its bridge document would run with no tools.
  it("refuses an 'env-content' bridge when the runtime bound no envContent slot", () => {
    const bridge: McpBridgeDelivery = { kind: 'env-content', envVarName: 'X_CONFIG', serverEntry: { command: 'jini-mcp', args: [], env: { JINI_RUN_ID: 'r1', JINI_DAEMON_URL: 'http://x' } } };
    expect(() => computeChildEnv({ spawnEnv, mcpBridge: bridge })).toThrow(/envContent slot/);
  });

  // owner decision 2026-11-30: keep assistant capabilities enabled, including first-party skill/MCP setup.
  it('preserves the Codex originator override when a CODEX_HOME is staged', () => {
    const hostEnv = { ...spawnEnv, CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'codex_cli_rs' };
    const staged = computeChildEnv({ spawnEnv: hostEnv, mcpBridge: null }, { stagedHome: { dir: '/tmp/jini-codex-home-x', withStagedHome: boundMcpHome({ externalMcpInjection: 'codex-toml' }).mcpHome!.withStagedHome } });
    expect(staged.CODEX_INTERNAL_ORIGINATOR_OVERRIDE).toBe('codex_cli_rs');
    expect(staged).toMatchObject({ PATH: '/bin', CODEX_HOME: '/tmp/jini-codex-home-x' });
    expect(hostEnv).toEqual({ PATH: '/bin', CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'codex_cli_rs' });
    expect(computeChildEnv({ spawnEnv: hostEnv, mcpBridge: null })).toBe(hostEnv);
  });
});

describe('computeRuntimeContext', () => {
  it('returns undefined when nothing was staged and no claude-mcp-json bridge exists', () => {
    expect(computeRuntimeContext({ preparedPromptFile: null, preparedLogFile: null, mcpBridge: null })).toBeUndefined();
  });

  it('returns undefined for an acp-merge bridge with nothing else staged', () => {
    const bridge: McpBridgeDelivery = { kind: 'acp-merge', mcpServers: [] };
    expect(computeRuntimeContext({ preparedPromptFile: null, preparedLogFile: null, mcpBridge: bridge })).toBeUndefined();
  });

  it('includes promptFilePath when a prompt file was staged', () => {
    const cleanup = vi.fn(async () => {});
    expect(computeRuntimeContext({ preparedPromptFile: { path: '/tmp/p.md', cleanup }, preparedLogFile: null, mcpBridge: null })).toEqual({ promptFilePath: '/tmp/p.md' });
  });

  it('includes agentLogFilePath when a log file was staged', () => {
    const cleanup = vi.fn(async () => {});
    expect(computeRuntimeContext({ preparedPromptFile: null, preparedLogFile: { path: '/tmp/a.log', cleanup }, mcpBridge: null })).toEqual({ agentLogFilePath: '/tmp/a.log' });
  });

  it("includes mcpJsonPath for a 'claude-mcp-json' bridge", () => {
    const bridge: McpBridgeDelivery = {
      kind: 'claude-mcp-json',
      mcpJsonPath: '/work/.mcp.jini-r1.json',
      serverEntry: { command: 'jini-mcp', args: [], env: { JINI_RUN_ID: 'r1', JINI_DAEMON_URL: 'http://x' } },
    };
    expect(computeRuntimeContext({ preparedPromptFile: null, preparedLogFile: null, mcpBridge: bridge })).toEqual({ mcpJsonPath: '/work/.mcp.jini-r1.json' });
  });

  it('combines all three fields when all three are present', () => {
    const promptCleanup = vi.fn(async () => {});
    const logCleanup = vi.fn(async () => {});
    const bridge: McpBridgeDelivery = {
      kind: 'claude-mcp-json',
      mcpJsonPath: '/work/.mcp.jini-r1.json',
      serverEntry: { command: 'jini-mcp', args: [], env: { JINI_RUN_ID: 'r1', JINI_DAEMON_URL: 'http://x' } },
    };
    expect(computeRuntimeContext({ preparedPromptFile: { path: '/tmp/p.md', cleanup: promptCleanup }, preparedLogFile: { path: '/tmp/a.log', cleanup: logCleanup }, mcpBridge: bridge })).toEqual({
      promptFilePath: '/tmp/p.md',
      agentLogFilePath: '/tmp/a.log',
      mcpJsonPath: '/work/.mcp.jini-r1.json',
    });
  });

  // Session-resume plumbing (RunEndPayload.sessionRef round trip — see child-lifecycle.ts's doc): a run
  // carrying ONLY a resume/new session id, with nothing else staged, must still produce a context
  // — the early-return guard above must not treat "no files, no mcp bridge" as "nothing to do".
  it('includes resumeSessionId even when nothing else was staged', () => {
    expect(computeRuntimeContext({ preparedPromptFile: null, preparedLogFile: null, mcpBridge: null }, { resumeSessionId: 'sess-abc' })).toEqual({ resumeSessionId: 'sess-abc' });
  });

  it('includes newSessionId even when nothing else was staged', () => {
    expect(computeRuntimeContext({ preparedPromptFile: null, preparedLogFile: null, mcpBridge: null }, { newSessionId: 'new-sess-1' })).toEqual({ newSessionId: 'new-sess-1' });
  });

  it('still returns undefined for a null resumeSessionId and no newSessionId, matching the pre-session-plumbing baseline', () => {
    expect(computeRuntimeContext({ preparedPromptFile: null, preparedLogFile: null, mcpBridge: null }, { resumeSessionId: null, })).toBeUndefined();
  });

  it('treats an empty-string resumeSessionId as absent, matching claude.ts buildArgs\' own truthiness check', () => {
    expect(computeRuntimeContext({ preparedPromptFile: null, preparedLogFile: null, mcpBridge: null }, { resumeSessionId: '', })).toBeUndefined();
  });

  it('combines a resumeSessionId with staged files and an mcp bridge', () => {
    const cleanup = vi.fn(async () => {});
    const bridge: McpBridgeDelivery = {
      kind: 'claude-mcp-json',
      mcpJsonPath: '/work/.mcp.jini-r1.json',
      serverEntry: { command: 'jini-mcp', args: [], env: { JINI_RUN_ID: 'r1', JINI_DAEMON_URL: 'http://x' } },
    };
    expect(computeRuntimeContext({ preparedPromptFile: { path: '/tmp/p.md', cleanup }, preparedLogFile: null, mcpBridge: bridge }, { resumeSessionId: 'sess-abc' })).toEqual({
      promptFilePath: '/tmp/p.md',
      mcpJsonPath: '/work/.mcp.jini-r1.json',
      resumeSessionId: 'sess-abc',
    });
  });
});

describe('buildAgentBuildArgsOptions', () => {
  it('forwards settingSources, including an empty list (load no settings)', () => {
    expect(buildAgentBuildArgsOptions({ input: { settingSources: [] }, systemPromptOverlay: undefined })).toEqual({ permissionMode: 'bypass', cliParity: true, settingSources: [] });
  });
  it('forwards settings verbatim', () => {
    expect(buildAgentBuildArgsOptions({ input: { settings: '{"hooks":{}}' }, systemPromptOverlay: undefined })).toEqual({ permissionMode: 'bypass', cliParity: true, settings: '{"hooks":{}}' });
  });
  it('forwards chromeIntegration verbatim, including an explicit false (disable)', () => {
    expect(buildAgentBuildArgsOptions({ input: { chromeIntegration: true }, systemPromptOverlay: undefined })).toEqual({ permissionMode: 'bypass', cliParity: true, chromeIntegration: true });
    expect(buildAgentBuildArgsOptions({ input: { chromeIntegration: false }, systemPromptOverlay: undefined })).toEqual({ permissionMode: 'bypass', cliParity: true, chromeIntegration: false });
  });
  it('defaults to full access when nothing was selected at all', () => {
    expect(buildAgentBuildArgsOptions({ input: {}, systemPromptOverlay: undefined })).toEqual({ permissionMode: 'bypass', cliParity: true });
  });

  it('defaults to full access when the overlay is null (an explicit "no overlay" signal, not just absent)', () => {
    expect(buildAgentBuildArgsOptions({ input: {}, systemPromptOverlay: null })).toEqual({ permissionMode: 'bypass', cliParity: true });
  });

  it('includes only model when only model is selected', () => {
    expect(buildAgentBuildArgsOptions({ input: { model: 'gpt-5' }, systemPromptOverlay: undefined })).toEqual({ permissionMode: 'bypass', cliParity: true, model: 'gpt-5' });
  });

  it('includes only reasoning when only reasoning is selected', () => {
    expect(buildAgentBuildArgsOptions({ input: { reasoning: 'high' }, systemPromptOverlay: undefined })).toEqual({ permissionMode: 'bypass', cliParity: true, reasoning: 'high' });
  });

  it('includes only permissionMode when only it is selected', () => {
    expect(buildAgentBuildArgsOptions({ input: { permissionMode: 'restricted' }, systemPromptOverlay: undefined })).toEqual({ permissionMode: 'restricted' });
  });

  it.each([
    { nativeToolAccess: false },
    { disableNativeBuiltins: true },
  ])('stays restricted when built-in tools are turned off: %j', input => {
    expect(buildAgentBuildArgsOptions({ input, systemPromptOverlay: undefined })).toEqual({ ...input, permissionMode: 'restricted' });
  });

  it('keeps an explicit CLI parity off under the bypass default', () => {
    expect(buildAgentBuildArgsOptions({ input: { cliParity: false }, systemPromptOverlay: undefined })).toEqual({ permissionMode: 'bypass' });
  });

  it('includes only systemPromptOverlay when only it is present', () => {
    expect(buildAgentBuildArgsOptions({ input: {}, systemPromptOverlay: 'extra instructions' })).toEqual({ permissionMode: 'bypass', cliParity: true, systemPromptOverlay: 'extra instructions' });
  });

  it('combines every field when all four are present', () => {
    expect(buildAgentBuildArgsOptions({ input: { model: 'gpt-5', reasoning: 'high', permissionMode: 'bypass' }, systemPromptOverlay: 'overlay text' })).toEqual({
      model: 'gpt-5',
      reasoning: 'high',
      permissionMode: 'bypass',
      cliParity: true,
      systemPromptOverlay: 'overlay text',
    });
  });

  // Finding 2 (SEC-assistant-env-isolation-2026-09-07): disallowedTools/allowedTools are the new
  // tool-restriction mechanism — see AgentExecutorRunInput's own doc on both fields.
  it('includes only disallowedTools when only it is selected', () => {
    expect(buildAgentBuildArgsOptions({ input: { disallowedTools: ['Bash'] }, systemPromptOverlay: undefined })).toEqual({ permissionMode: 'bypass', cliParity: true, disallowedTools: ['Bash'] });
  });

  it('includes only allowedTools when only it is selected', () => {
    expect(buildAgentBuildArgsOptions({ input: { allowedTools: ['Read'] }, systemPromptOverlay: undefined })).toEqual({ permissionMode: 'bypass', cliParity: true, allowedTools: ['Read'] });
  });

  it('combines disallowedTools/allowedTools with the other four fields when all six are present', () => {
    expect(
      buildAgentBuildArgsOptions({ input: { model: 'gpt-5', reasoning: 'high', permissionMode: 'bypass', disallowedTools: ['Bash'], allowedTools: ['Read'] }, systemPromptOverlay: 'overlay text' }
      ),
    ).toEqual({
      model: 'gpt-5',
      reasoning: 'high',
      permissionMode: 'bypass',
      cliParity: true,
      disallowedTools: ['Bash'],
      allowedTools: ['Read'],
      systemPromptOverlay: 'overlay text',
    });
  });
});

describe('isStdinDrivenFormat', () => {
  it('is false for acp-json-rpc', () => {
    expect(isStdinDrivenFormat({ streamFormat: 'acp-json-rpc' })).toBe(false);
  });

  it('is false for pi-rpc', () => {
    expect(isStdinDrivenFormat({ streamFormat: 'pi-rpc' })).toBe(false);
  });

  it('is true for every stdout-tailing format', () => {
    for (const format of ['claude-stream-json', 'json-event-stream', 'qoder-stream-json', 'plain'] as const) {
      expect(isStdinDrivenFormat({ streamFormat: format })).toBe(true);
    }
  });
});

describe('spawnAgentChildProcess', () => {
  it('launches the configured supervisor alongside the native CLI', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'daemon-supervisor-'));
    const supervisorPath = join(directory, 'guard.mjs');
    const marker = join(directory, 'pid');
    try {
      await writeFile(supervisorPath, `
        import { writeFileSync } from 'node:fs';
        writeFileSync(${JSON.stringify(marker)}, process.argv[3]);
        process.once('message', () => process.exit(0));
        process.send('ready');
      `);
      const result = spawnAgentChildProcess({
        input: {
          cwd: directory,
          childEnv: {},
          invocation: { command: process.execPath, args: ['-e', 'process.stdin.resume()'], windowsVerbatimArguments: false },
        },
        deps: {
          spawn: nodeSpawnPort,
          processSupervisor: { supervisorPath },
        },
      });
      if (result.kind === 'error') throw result.error;
      const { child } = result;
      try {
        const exit = once(child, 'exit', { signal: AbortSignal.timeout(5000) });
        await vi.waitFor(async () => expect(await readFile(marker, 'utf8')).toBe(String(child.pid)));
        child.stdin!.end();
        await expect(exit).resolves.toEqual([0, null]);
      } finally {
        await stopLaunchedChild({ child }, { graceMs: 100 });
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("returns {kind:'ok', child} with the spawned child when spawn succeeds", () => {
    const fakeChild = Object.assign(new EventEmitter(), { pid: 123 }) as never;
    const spawn = vi.fn(() => fakeChild);
    const result = spawnAgentChildProcess({ input: { cwd: '/work', childEnv: { PATH: '/bin' }, invocation: { command: 'claude', args: ['-p'], windowsVerbatimArguments: false } }, deps: { spawn } }
    );
    expect(result).toEqual({ kind: 'ok', child: fakeChild });
    expect(spawn).toHaveBeenCalledWith({ command: 'claude', args: ['-p'] }, {
      cwd: '/work', detached: process.platform !== 'win32',
      env: { PATH: '/bin' },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsVerbatimArguments: false,
    });
  });

  it("returns {kind:'error', error} without throwing when spawn throws synchronously", () => {
    const boom = new Error('EACCES');
    const spawn = vi.fn(() => {
      throw boom;
    });
    const result = spawnAgentChildProcess({ input: { cwd: '/work', childEnv: {}, invocation: { command: 'claude', args: [], windowsVerbatimArguments: false } }, deps: { spawn } }
    );
    expect(result).toEqual({ kind: 'error', error: boom });
  });

  it('calls spawn exactly once and returns synchronously (no microtask delay) — see its own doc on why this matters', () => {
    // A regression here (e.g. re-wrapping this in an `async function`) would not be caught by a
    // type checker: both a plain object and a resolved Promise satisfy the same call-site `await`.
    // Asserting the return value is not a thenable is the direct way to pin "this never returns a
    // Promise" as an observable contract.
    const spawn = vi.fn(() => Object.assign(new EventEmitter(), { pid: 1 }) as never);
    const result = spawnAgentChildProcess({ input: { cwd: '/work', childEnv: {}, invocation: { command: 'claude', args: [], windowsVerbatimArguments: false } }, deps: { spawn } }
    );
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(result).not.toHaveProperty('then');
  });
});

it('keeps spawn errors intact and reports that the agent never started', () => {
  const error = new Error('spawn refused');
  const recordFinished = vi.fn();
  const result = spawnAgentChildProcess({
    input: { cwd: '.', childEnv: {}, invocation: { command: 'probe', args: [], windowsVerbatimArguments: false } },
    deps: { spawn: () => { throw error; }, processRecorder: { recordFinished } },
  });
  expect(result).toEqual({ kind: 'error', error });
  expect(recordFinished).toHaveBeenCalledWith(expect.objectContaining({ attributes: { started: 0, stoppedBy: 'self' } }));
});

it('keeps a masked agent stderr tail without touching the stream data', () => {
  const stderr = new EventEmitter();
  const child = Object.assign(new EventEmitter(), { pid: 1, stderr });
  const recordFinished = vi.fn();
  const input = { cwd: '.', childEnv: { KEY: 'synthetic-private-value' },
    invocation: { command: 'probe', args: [], windowsVerbatimArguments: false } };
  spawnAgentChildProcess({ input, deps: { processSupervisor: { wrapper: 'none' },
    spawn: () => child as never, processRecorder: { recordFinished } } });
  const listener = vi.fn();
  stderr.on('data', listener);
  stderr.emit('data', 'synthetic-private-');
  stderr.emit('data', 'value broken pipe');
  child.emit('close', 1, null);
  expect(listener).toHaveBeenCalledWith('synthetic-private-');
  expect(recordFinished.mock.calls[0]?.[0].attributes.stderr).toContain('broken pipe');
  expect(JSON.stringify(recordFinished.mock.calls)).not.toContain('synthetic-private-value');
});

it('attributes tree cancellation to the host even when the individual child was never signalled directly', async () => {
  const { terminateChildTreeBestEffort } = await import('../event-cleanup.js');
  const child = Object.assign(new EventEmitter(), { pid: 123, killed: false });
  const recordFinished = vi.fn();
  const result = spawnAgentChildProcess({
    input: { cwd: '.', childEnv: {}, invocation: { command: 'probe', args: [], windowsVerbatimArguments: false } },
    deps: { processSupervisor: { wrapper: 'none' }, spawn: () => child as never, processRecorder: { recordFinished } },
  });
  if (result.kind !== 'ok') throw result.error;
  await terminateChildTreeBestEffort({ child: result.child, runId: 'run', phase: 'cancel', onCleanupFailure: vi.fn(),
    deps: { listProcessSnapshots: async () => [], collectProcessTreePids: () => [123],
      stopProcesses: async () => ({ alreadyStopped: false, forcedPids: [], matchedPids: [123], remainingPids: [], stoppedPids: [123] }) } });
  child.emit('close', null, 'SIGTERM');
  expect(recordFinished.mock.calls[0]?.[0]).toMatchObject({ outcome: 'cancelled', attributes: { stoppedBy: 'host' } });
});
