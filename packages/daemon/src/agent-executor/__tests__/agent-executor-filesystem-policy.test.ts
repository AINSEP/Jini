import { mkdtempSync, mkdirSync, realpathSync, existsSync, statSync, writeFileSync, rmSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import type { ChildProcess, spawn } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { getAgentDef } from '@jini-ai/agent-runtime';
import {
  type AgentLaunchResolution,
  type RuntimeBuildOptions,
  type RuntimeAgentDef,
} from '@jini-ai/core/contracts/agents';
import { createInMemoryEventLog } from '../../event-log.js';
import type { AgentRuntimeStrategies } from '../../ports/agent-runtime.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { createAgentExecutor } from '../index.js';
import { fixtureLaunchModel } from './model-discovery-fixture.js';
import { runtimeFixture, agentRuntimeFixture } from './runtime-fixture.js';

const claudeAgentDef = getAgentDef({ id: 'claude' })!;

// Only the simulated Claude adapter attests per-run MCP isolation; no real CLI capability is claimed.
// Codex grants personal MCP independently because this filesystem fixture stages no isolated home.
describe('executor filesystem policy (owner 2026-10-23)', () => {
  it('stages private Codex scratch when the host supplies no temp variables', async () => {
    const site = mkdtempSync(join(tmpdir(), 'executor-codex-scratch-'));
    const executable = join(site, 'codex');
    writeFileSync(executable, 'fixture, never executed');
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    let scratchExistedAtSpawn = false;
    const runtime = runtimeFixture({ spawn: (_command, _args, { env }) => {
      const temp = env?.TMPDIR;
      scratchExistedAtSpawn = temp !== undefined && existsSync(temp);
      throw new Error('fixture spawn failure');
    } });
    const spawnChild = vi.spyOn(runtime, 'spawn');
    try {
      const executor = createAgentExecutor({ lifecycle, runtime, hostEnv: { PATH: '/bin', HOME: site },
        agentRuntime: agentRuntimeFixture({ resolveModelForLaunch: fixtureLaunchModel,
          resolveAgentLaunch: () => ({ selectedPath: executable, pathResolvedPath: executable, configuredOverridePath: null,
            launchPath: executable, launchKind: 'selected', childPathPrepend: [], diagnostic: null }),
          applyAgentLaunchEnv: ({ env }) => env, ensureAgentCapabilities: async () => {}, assertClaudeFilesystemSupport: async () => false }),
      }, { logger: { warn: vi.fn() } });
      const { run } = await lifecycle.start({ contextRef: 'codex-scratch' });
      await expect(executor.run({ runId: run.id, agentId: 'codex', cwd: site, prompt: 'hello' }, {
        filesystemRoot: site, nativeToolAccess: true, nativeCapabilities: { userMcp: true }, permissionMode: 'bypass', cliParity: true,
      })).rejects.toMatchObject({ code: 'AGENT_SPAWN_FAILED' });
      expect(spawnChild).toHaveBeenCalledOnce();
      const env = spawnChild.mock.calls[0]?.[1]?.env;
      const temp = env?.TMPDIR;
      if (temp === undefined) throw new Error('fixture expected private scratch');
      expect(temp.startsWith(join(realpathSync(site), '.agent-runtime', 'tmp-'))).toBe(true);
      expect(env?.TMP).toBe(temp);
      expect(env?.TEMP).toBe(temp);
      expect(scratchExistedAtSpawn).toBe(true);
      expect(existsSync(temp)).toBe(false);
    } finally { rmSync(site, { recursive: true, force: true }); }
  });

  it.each(['missing-root', 'unsupported-version', 'unsupported-agent', 'unsupported-def-positive-probe', 'unknown', 'missing-adapter', 'null-adapter', 'unusable-adapter', 'staging-error'] as const)(
    'refuses explicit local-full before spawn with a cause-specific message (%s)', async scenario => {
      const site = mkdtempSync(join(tmpdir(), 'executor-local-full-'));
      if (scenario === 'staging-error') writeFileSync(join(site, '.agent-runtime'), 'fixture, not a directory');
      const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
      const probe = vi.fn(async () => scenario === 'unknown' ? undefined : scenario !== 'unsupported-version' && scenario !== 'unsupported-agent');
      const agentRuntime = agentRuntimeFixture({ resolveModelForLaunch: fixtureLaunchModel,
        resolveAgentLaunch: () => ({ selectedPath: process.execPath, pathResolvedPath: process.execPath, configuredOverridePath: null,
          launchPath: process.execPath, launchKind: 'selected', childPathPrepend: [], diagnostic: null }),
        applyAgentLaunchEnv: ({ env }) => env, ensureAgentCapabilities: async () => {}, assertClaudeFilesystemSupport: probe });
      const spawnChild = vi.fn(() => { throw new Error('unexpected spawn'); });
      const { localAccessProtection } = agentRuntime.strategies.for({ def: claudeAgentDef });
      const strategies = scenario === 'missing-adapter' ? { localAccessProtection } as AgentRuntimeStrategies
        : scenario === 'null-adapter' ? { localAccessProtection, filesystem: null } as unknown as AgentRuntimeStrategies
        : scenario === 'unusable-adapter' ? { localAccessProtection, filesystem: {} } as unknown as AgentRuntimeStrategies
        : undefined;
      try {
        const executor = createAgentExecutor({ lifecycle, hostEnv: { PATH: '/bin', HOME: site },
          runtime: runtimeFixture({ spawn: spawnChild }),
          agentRuntime: strategies ? { ...agentRuntime, strategies: { for: () => strategies } } : agentRuntime });
        const { run } = await lifecycle.start({ contextRef: 'local-full' });
        const missingRoot = scenario === 'missing-root';
        const failure = await executor.run({ runId: run.id, agentId: ['unsupported-agent', 'unsupported-def-positive-probe'].includes(scenario) ? 'codex' : 'claude', cwd: site, prompt: 'hello' }, {
          ...(missingRoot ? {} : { filesystemRoot: site }), filesystemAccess: 'local-full',
          nativeToolAccess: true, nativeCapabilities: { userMcp: true }, permissionMode: 'bypass', cliParity: true,
        }).then(() => null, (error: unknown) => error as { code?: string; message?: string });
        const expected = {
          'missing-root': { code: 'FILESYSTEM_POLICY_INVALID', text: 'Open a folder' },
          'unsupported-version': { code: 'FILESYSTEM_POLICY_UNSUPPORTED', text: 'Local access protection requires Claude Code 2.1.285 or later.', detail: 'VERSION_UNSUPPORTED' },
          'unsupported-agent': { code: 'FILESYSTEM_POLICY_UNSUPPORTED', text: 'Codex CLI does not support local access protection. There is no supported CLI version for this agent.', detail: 'AGENT_NOT_SUPPORTED' },
          'unsupported-def-positive-probe': { code: 'FILESYSTEM_POLICY_UNSUPPORTED', text: 'Codex CLI does not support local access protection. There is no supported CLI version for this agent.', detail: 'AGENT_NOT_SUPPORTED' },
          unknown: { code: 'FILESYSTEM_POLICY_UNSUPPORTED', text: 'the CLI version is unknown', detail: 'VERSION_UNKNOWN' },
          'missing-adapter': { code: 'FILESYSTEM_POLICY_UNSUPPORTED', text: 'has no filesystem policy', detail: 'NO_FILESYSTEM_SLOT' },
          'null-adapter': { code: 'FILESYSTEM_POLICY_UNSUPPORTED', text: 'has no filesystem policy', detail: 'NO_FILESYSTEM_SLOT' },
          'unusable-adapter': { code: 'FILESYSTEM_POLICY_UNSUPPORTED', text: 'has no filesystem policy', detail: 'NO_FILESYSTEM_SLOT' },
          'staging-error': { code: 'FILESYSTEM_POLICY_UNSUPPORTED', text: 'staging the private runtime folder failed', detail: 'STAGING_FAILED' },
        }[scenario];
        if (failure === null) throw new Error('expected the run to fail');
        expect(failure).toMatchObject({ code: expected.code });
        expect(failure.message).toContain(expected.text);
        if ('detail' in expected) expect(failure.message).toContain(`[FILESYSTEM_POLICY_UNSUPPORTED:${expected.detail}]`);
        if (scenario === 'staging-error') expect(failure.message).not.toContain(site);
        expect(probe).toHaveBeenCalledTimes(missingRoot ? 0 : 1);
        if (scenario === 'staging-error') expect(statSync(join(site, '.agent-runtime')).isFile()).toBe(true);
        else expect(existsSync(join(site, '.agent-runtime'))).toBe(false);
        expect(spawnChild).not.toHaveBeenCalled();
        expect((await lifecycle.get({ runId: run.id }))?.state).toBe('failed');
      } finally { rmSync(site, { recursive: true, force: true }); }
    },
  );

  it.each(['outside-image', 'outside-directory', 'wrong-cwd', 'invalid-settings', 'unsupported-claude', 'codex', 'unknown-version', 'valid', 'configured-temp', 'long-configured-temp'] as const)('enforces %s through the real executor before spawn', async scenario => {
    const base = mkdtempSync(join(tmpdir(), 'executor-filesystem-'));
    const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const site = join(base, 'site'); mkdirSync(site);
      const executable = join(base, 'claude'); writeFileSync(executable, 'fixture, never executed');
      const runtimeTempBase = scenario === 'configured-temp' ? '/tmp/own-runtime'
        : scenario === 'long-configured-temp' ? '/tmp/a-runtime-base-that-is-too-long-for-unix-sockets' : undefined;
      const childEnv = { PATH: '/bin', HOME: base, TMPDIR: '/shared/login-temp', TMP: '/shared/tmp', TEMP: '/shared/temp' };
      const image = join(base, 'outside-image.png'); writeFileSync(image, 'OUTSIDE_CANARY');
      const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
      const verify = vi.fn(async () => scenario === 'codex' || scenario === 'unsupported-claude' ? false : scenario === 'unknown-version' ? undefined : true);
      const actualDef = scenario === 'codex' ? getAgentDef({ id: 'codex' })! : claudeAgentDef;
      let buildOptions: RuntimeBuildOptions | undefined;
      let tempDir: string | undefined;
      let tempExistedAtSpawn = false;
      let runtimeTempMode: number | undefined;
      let runtimeTempRealpath: string | undefined;
      let capturedEnv: NodeJS.ProcessEnv | undefined;
      // Claude carries its own verified per-run isolation claim (2026-12-10); no fixture claim is needed.
      const def: RuntimeAgentDef = { ...actualDef, buildArgs: (required, optional) => {
        buildOptions = optional?.options;
        return actualDef.buildArgs(required, optional);
      } };
      const argsSeen: string[][] = [];
      const spawnChild = vi.fn((_command: string, args: readonly string[], options: { env?: NodeJS.ProcessEnv }) => {
        argsSeen.push([...args]);
        capturedEnv = options.env;
        tempDir = options.env?.TMPDIR;
        tempExistedAtSpawn = Boolean(tempDir && existsSync(tempDir));
        if (def.id === 'claude' && process.platform !== 'win32') {
          runtimeTempMode = statSync(options.env!.CLAUDE_CODE_TMPDIR!).mode & 0o777;
          runtimeTempRealpath = realpathSync(options.env!.CLAUDE_CODE_TMPDIR!);
        }
        throw new Error('stop after policy capture');
      });
      // The daemon's own CLAUDE_CODE_TMPDIR must neither reach the child nor widen its policy (SEC-001).
      const executor = createAgentExecutor({ lifecycle, hostEnv: { ...childEnv, CLAUDE_CODE_TMPDIR: '/ambient/claude-temp' }, runtime: runtimeFixture({ spawn: spawnChild as unknown as typeof spawn }), agentRuntime: agentRuntimeFixture({ getAgentDef: () => def, resolveModelForLaunch: fixtureLaunchModel, resolveAgentLaunch: () => ({ selectedPath: executable, pathResolvedPath: executable, configuredOverridePath: null,
          launchPath: executable, launchKind: 'selected', childPathPrepend: [], diagnostic: null }) as AgentLaunchResolution, applyAgentLaunchEnv: ({ env }) => env, ensureAgentCapabilities: async () => {}, assertClaudeFilesystemSupport: verify }) });
      const { run } = await lifecycle.start({ contextRef: 'filesystem-test' });
      const result = executor.run({ runId: run.id, agentId: def.id, cwd: scenario === 'wrong-cwd' ? base : site, prompt: 'hello' }, {
        filesystemRoot: site, nativeToolAccess: true, nativeCapabilities: { userMcp: scenario === 'codex' }, permissionMode: 'bypass', cliParity: true,
        ...(scenario === 'invalid-settings' ? { settings: 'not JSON' } : {}),
        ...(scenario === 'outside-image' ? { imagePaths: [image] } : {}),
        ...(scenario === 'outside-directory' ? { extraAllowedDirs: [base] } : {}),
        ...(runtimeTempBase ? { env: { ...childEnv, CLAUDE_CODE_TMPDIR: runtimeTempBase } } : {}),
      });
      if (['valid', 'unknown-version', 'unsupported-claude', 'codex', 'configured-temp', 'long-configured-temp'].includes(scenario)) {
        await expect(result).rejects.toMatchObject({ code: 'AGENT_SPAWN_FAILED' });
        expect(spawnChild).toHaveBeenCalledOnce();
        expect(tempDir?.startsWith(join(realpathSync(site), '.agent-runtime', 'tmp-'))).toBe(true);
        expect(tempExistedAtSpawn).toBe(true);
        expect(capturedEnv?.TMP).toBe(tempDir); expect(capturedEnv?.TEMP).toBe(tempDir);
        const runTempBase = capturedEnv?.CLAUDE_CODE_TMPDIR;
        if (def.id === 'claude' && process.platform !== 'win32') {
          expect(runTempBase).toMatch(/^\/(?:private\/)?var\/tmp\/jini-[A-Za-z0-9]{6}$/);
          expect(runTempBase).toBe(runtimeTempRealpath);
          expect(runtimeTempMode).toBe(0o700);
          expect(Buffer.byteLength(join(runtimeTempRealpath!, `claude-${process.getuid?.()}`))).toBeLessThanOrEqual(44);
          expect(existsSync(runTempBase!)).toBe(false);
        }
        expect(existsSync(tempDir!)).toBe(false); // Startup failure cleans only this run's temp.
        if (scenario === 'codex' || scenario === 'unsupported-claude') {
          expect(buildOptions?.filesystemRoot).toBeUndefined();
          if (scenario === 'unsupported-claude') {
            expect(buildOptions?.settingSources).toEqual([]);
            expect(argsSeen[0]![argsSeen[0]!.indexOf('--setting-sources') + 1]).toBe('');
          }
          expect(buildOptions?.systemPromptOverlay).toContain('files and shell are not folder-limited for this agent');
          expect(warnings).toHaveBeenCalledWith('[agent-executor] files and shell are not folder-limited for this agent');
        } else {
          expect(argsSeen[0]).toContain('bypassPermissions');
          expect(argsSeen[0]).toContain('--strict-mcp-config');
          expect(argsSeen[0]).not.toContain('--add-dir');
          const settings = JSON.parse(argsSeen[0]![argsSeen[0]!.indexOf('--settings') + 1]!);
          expect(settings.permissions.blockReadsOutsideWorkingDirectories).toBe(true);
          // Assert the final --settings after both merges, not just the options handed to buildArgs.
          const suffix = `claude-${process.getuid?.()}`;
          const runtimeTemp = join(runTempBase ?? '', suffix);
          const lexicalTemp = runtimeTemp.replace(/^\/private(?=\/var\/)/, '');
          const runtimePaths = process.platform === 'win32' ? [] : process.platform === 'darwin' ? [lexicalTemp, `/private${lexicalTemp}`] : [runtimeTemp];
          for (const denied of (runtimeTempRealpath ? settings.sandbox.filesystem.denyRead : []) as string[]) {
            const canonicalDeny = existsSync(denied) ? realpathSync(denied) : resolve(denied);
            expect(runtimeTempRealpath === canonicalDeny || runtimeTempRealpath?.startsWith(canonicalDeny + sep)).toBe(false);
          }
          expect(settings.sandbox.filesystem.allowWrite).toEqual([realpathSync(site), tempDir, ...runtimePaths]);
          expect(settings.sandbox.filesystem.allowRead).toEqual(expect.arrayContaining(runtimePaths));
          expect(settings.sandbox.filesystem.denyRead).toEqual(expect.arrayContaining(['/tmp', '/private/tmp', '/shared/login-temp', '/shared/tmp', '/shared/temp']));
          for (const denied of ['/tmp', '/private/tmp', `/tmp/${suffix}`, `/private/tmp/${suffix}`, '/shared/login-temp', base, image,
            ...(runtimeTempBase ? [join(runtimeTempBase, suffix)] : [])]) {
            expect(settings.sandbox.filesystem.allowRead).not.toContain(denied);
            expect(settings.sandbox.filesystem.allowWrite).not.toContain(denied);
          }
          expect(buildOptions?.filesystemRuntimeTempBase).toBe(process.platform === 'win32' ? undefined : runTempBase);
          expect(settings.sandbox.enabled).toBe(process.platform !== 'win32');
          expect(settings.sandbox.failIfUnavailable).toBe(process.platform !== 'win32');
          expect(settings.sandbox.allowUnsandboxedCommands).toBe(process.platform === 'win32');
          expect(settings.sandbox.filesystem.allowRead).not.toContain(tmpdir());
          expect(JSON.stringify(settings)).not.toContain('/ambient');
          if (scenario === 'unknown-version') expect(warnings).toHaveBeenCalledWith('[agent-executor] Could not determine filesystem capability. Applying the read block and sandbox settings. (error ERR-0000-0000-0000-0000)');
        }
        expect(JSON.stringify(warnings.mock.calls)).not.toContain('OUTSIDE_CANARY');
        expect(JSON.stringify(argsSeen)).not.toContain('OUTSIDE_CANARY');
      } else {
        await expect(result).rejects.toMatchObject({ code: scenario === 'invalid-settings' ? 'FILESYSTEM_POLICY_UNSUPPORTED' : 'FILESYSTEM_POLICY_INVALID' });
        expect(spawnChild).not.toHaveBeenCalled();
        if (scenario !== 'invalid-settings') expect(verify).not.toHaveBeenCalled();
      }
      expect((await lifecycle.get({ runId: run.id }))?.state).toBe('failed');
    } finally { warnings.mockRestore(); rmSync(base, { recursive: true, force: true }); }
  });

  it.skipIf(process.platform === 'win32').each([
    { ending: 'exit', code: 0, signal: null, state: 'succeeded' },
    { ending: 'crash', code: null, signal: 'SIGKILL', state: 'failed' },
    { ending: 'abort', code: null, signal: 'SIGTERM', state: 'cancelled' },
  ] as const)('isolates overlapping Claude runs and cleans scratch on $ending', async ({ ending, code, signal, state }) => {
    const h = scratchHarness({});
    try {
      const first = await h.start({});
      const second = await h.start({});
      const [firstBase, secondBase] = h.environments.map(env => env.CLAUDE_CODE_TMPDIR!);
      expect(firstBase).toMatch(/^\/(?:private\/)?var\/tmp\/jini-[A-Za-z0-9]{6}$/);
      expect(secondBase).toMatch(/^\/(?:private\/)?var\/tmp\/jini-[A-Za-z0-9]{6}$/);
      expect(firstBase).not.toBe(secondBase);
      expect(statSync(firstBase!).mode & 0o777).toBe(0o700);
      expect(statSync(secondBase!).mode & 0o777).toBe(0o700);
      for (const [index, otherBase] of [[0, secondBase], [1, firstBase]] as const) {
        for (const deniedBase of ['/tmp', '/private/tmp', '/tmp/operator-session', '/tmp/caller-session', otherBase]) {
          const denied = join(deniedBase!, `claude-${process.getuid?.()}`);
          expect(h.policies[index]!.allowRead).not.toContain(denied);
          expect(h.policies[index]!.allowWrite).not.toContain(denied);
          expect(h.policies[index]!.allowRead).not.toContain(`/private${denied}`);
          expect(h.policies[index]!.allowWrite).not.toContain(`/private${denied}`);
        }
      }
      if (ending === 'abort') await h.lifecycle.cancel({ runId: first.id });
      else {
        // A clean exit needs real assistant output, or the executor reports an empty run as failed.
        if (ending === 'exit') await h.reply({ index: 0 });
        h.children[0]!.emit('close', code, signal);
      }
      expect((await h.lifecycle.waitForTerminal({ runId: first.id })).state).toBe(state);
      expect(existsSync(firstBase!)).toBe(false);
      expect(existsSync(secondBase!)).toBe(true);
      if (ending === 'abort') expect(h.stopProcesses).toHaveBeenCalledOnce();
      h.children[1]!.emit('close', 0, null);
      await h.lifecycle.waitForTerminal({ runId: second.id });
      for (const env of h.environments) {
        expect(existsSync(env.CLAUDE_CODE_TMPDIR!)).toBe(false);
        expect(existsSync(env.TMPDIR!)).toBe(false);
      }
    } finally { h.cleanup({}); }
  });

  it.skipIf(process.platform === 'win32')('cleans an asynchronous spawn failure without removing another run\'s scratch', async () => {
    const h = scratchHarness({ failSecondSpawn: true });
    try {
      const first = await h.start({});
      await expect(h.start({})).rejects.toMatchObject({ code: 'AGENT_SPAWN_FAILED' });
      expect(existsSync(h.environments[1]!.CLAUDE_CODE_TMPDIR!)).toBe(false);
      expect(existsSync(h.environments[1]!.TMPDIR!)).toBe(false);
      expect(existsSync(h.environments[0]!.CLAUDE_CODE_TMPDIR!)).toBe(true);
      h.children[0]!.emit('close', 0, null);
      await h.lifecycle.waitForTerminal({ runId: first.id });
      expect(existsSync(h.environments[0]!.CLAUDE_CODE_TMPDIR!)).toBe(false);
    } finally { h.cleanup({}); }
  });
});

/** Real private directories and policy; all subprocess and process-control effects use DI fakes. */
function scratchHarness({ failSecondSpawn = false }: { failSecondSpawn?: boolean }, _options = {}) {
  const base = mkdtempSync(join(tmpdir(), 'executor-scratch-'));
  const site = join(base, 'site'); mkdirSync(site);
  const executable = join(base, 'claude'); writeFileSync(executable, 'fixture, never executed');
  const children: ChildProcess[] = [];
  const environments: NodeJS.ProcessEnv[] = [];
  const policies: { allowRead: string[]; allowWrite: string[] }[] = [];
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const stopProcesses = vi.fn(async () => {
    children[0]!.emit('close', null, 'SIGTERM');
    return { alreadyStopped: false, forcedPids: [], matchedPids: [4242], remainingPids: [], stoppedPids: [4242] };
  });
  const executor = createAgentExecutor({ lifecycle, hostEnv: { PATH: '/bin', HOME: base, CLAUDE_CODE_TMPDIR: '/tmp/operator-session' }, runtime: runtimeFixture({ listProcessSnapshots: async () => [], stopProcesses: stopProcesses, spawn: ((_command: string, args: readonly string[], options: { env: NodeJS.ProcessEnv }) => {
      const child = Object.assign(new EventEmitter(), { pid: 4242 + children.length, killed: false,
        stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), kill: vi.fn(() => true) }) as unknown as ChildProcess;
      children.push(child); environments.push(options.env);
      policies.push(JSON.parse(args[args.indexOf('--settings') + 1]!).sandbox.filesystem);
      queueMicrotask(() => {
        if (failSecondSpawn && children.length === 2) child.emit('error', new Error('fixture spawn failure'));
        else child.emit('spawn');
      });
      return child;
    }) as unknown as typeof spawn }), agentRuntime: agentRuntimeFixture({ getAgentDef: () => claudeAgentDef, resolveModelForLaunch: fixtureLaunchModel, resolveAgentLaunch: () => ({ selectedPath: executable, pathResolvedPath: executable, configuredOverridePath: null,
      launchPath: executable, launchKind: 'selected', childPathPrepend: [], diagnostic: null }) as AgentLaunchResolution, applyAgentLaunchEnv: ({ env }) => env, ensureAgentCapabilities: async () => {}, assertClaudeFilesystemSupport: async () => true }) });
  return { children, environments, policies, lifecycle, stopProcesses,
    reply: async ({ index }: { index: number }, _options = {}) => {
      (children[index]!.stdout as PassThrough).write(`${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'done' }] } })}\n`);
      await new Promise(resolve => setImmediate(resolve));
    },
    start: async (_input = {}, _options = {}) => {
      const { run } = await lifecycle.start({ contextRef: 'scratch-isolation' });
      await executor.run({ runId: run.id, agentId: 'claude', cwd: site, prompt: 'hello' }, {
        filesystemRoot: site, nativeToolAccess: true, nativeCapabilities: { userMcp: false }, permissionMode: 'bypass', cliParity: true,
        env: { CLAUDE_CODE_TMPDIR: '/tmp/caller-session' },
      });
      return run;
    },
    cleanup: (_input = {}, _options = {}) => {
      for (const env of environments) if (env.CLAUDE_CODE_TMPDIR?.match(/^\/(?:private\/)?var\/tmp\/jini-/)) rmSync(env.CLAUDE_CODE_TMPDIR, { recursive: true, force: true });
      rmSync(base, { recursive: true, force: true });
    },
  };
}
