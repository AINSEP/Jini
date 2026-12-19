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
import type { AgentRuntimePort, AgentRuntimeStrategies } from '../../ports/agent-runtime.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { createAgentExecutor } from '../index.js';
import { fixtureLaunchModel } from './model-discovery-fixture.js';
import { runtimeFixture, agentRuntimeFixture } from './runtime-fixture.js';

const unsupportedAgentMessage = 'Codex CLI does not support local access protection. There is no supported CLI version for this agent. [FILESYSTEM_POLICY_UNSUPPORTED:AGENT_NOT_SUPPORTED]';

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

  it.each([
    { name: 'missing root', filesystemRoot: false, agentId: 'claude', support: true, probes: 0,
      code: 'FILESYSTEM_POLICY_INVALID', message: 'Local access needs a workspace folder to protect your settings. Open a folder and try again.' },
    { name: 'unsupported agent', filesystemRoot: true, agentId: 'codex', support: false, probes: 1,
      code: 'FILESYSTEM_POLICY_UNSUPPORTED', message: unsupportedAgentMessage },
    { name: 'unsupported agent with positive probe', filesystemRoot: true, agentId: 'codex', support: true, probes: 1,
      code: 'FILESYSTEM_POLICY_UNSUPPORTED', message: unsupportedAgentMessage },
  ])('refuses local-full for $name', async ({ filesystemRoot, agentId, support, probes, code, message }) => {
    const probe = vi.fn(async () => support);
    await withLocalFullFixture({ probe }, async h => {
      const root = filesystemRoot ? { filesystemRoot: h.site } : {};
      await h.expectRefusal({ agentId, root, code, message });
      expect(probe).toHaveBeenCalledTimes(probes);
      expect(existsSync(h.runtimeDir)).toBe(false);
    });
  });

  it.each([
    { name: 'fork', binary: 'openclaude', stdout: '9.0.0 (Claude Code)', reads: 0,
      status: 'unsupported-implementation',
      message: 'This CLI implementation does not support local access protection. Select an official Claude Code executable and try again. [FILESYSTEM_POLICY_UNSUPPORTED:IMPLEMENTATION_UNSUPPORTED]' },
    { name: 'old CLI', binary: 'claude', stdout: '2.1.284 (Claude Code)', reads: 1,
      status: 'unsupported',
      message: 'Local access protection requires Claude Code 2.1.285 or later. Update Claude Code and try again. [FILESYSTEM_POLICY_UNSUPPORTED:VERSION_UNSUPPORTED]' },
    { name: 'unknown version', binary: 'claude', stdout: 'unknown version', reads: 2,
      status: 'unknown',
      message: 'Local access could not be confirmed for Claude Code: the CLI version is unknown. Update the CLI and try again. [FILESYSTEM_POLICY_UNSUPPORTED:VERSION_UNKNOWN]' },
  ])('preflights and refuses local-full for $name using the real probe', async ({ binary, stdout, reads, status, message }) => {
    const invocation = await vi.importActual<Pick<typeof import('@jini-ai/agent-runtime'), 'execAgentFile'>>(
      '../../../../agent-runtime/src/invocation.js',
    );
    const version = vi.spyOn(invocation, 'execAgentFile').mockResolvedValue({ stdout, stderr: '' });
    try {
      await withLocalFullFixture({ binary }, async h => {
        expect(await h.preflight()).toBe(status);
        await h.expectRefusal({ agentId: 'claude', root: { filesystemRoot: h.site }, code: 'FILESYSTEM_POLICY_UNSUPPORTED', message });
        expect(version).toHaveBeenCalledTimes(reads);
        for (const [request] of version.mock.calls) expect(request).toEqual({ command: h.executable, args: ['--version'] });
        expect(existsSync(h.runtimeDir)).toBe(false);
      });
    } finally {
      version.mockRestore();
    }
  });

  it.each([
    { name: 'missing', slot: undefined },
    { name: 'null', slot: null },
    { name: 'unusable', slot: {} },
  ])('refuses local-full for a $name filesystem slot', async ({ slot }) => {
    const probe = vi.fn(async () => true);
    await withLocalFullFixture({ probe, override: { slot } }, async h => {
      await h.expectRefusal({ agentId: 'claude', root: { filesystemRoot: h.site }, code: 'FILESYSTEM_POLICY_UNSUPPORTED',
        message: 'Local access is not available for Claude Code: its agent runtime has no filesystem policy. [FILESYSTEM_POLICY_UNSUPPORTED:NO_FILESYSTEM_SLOT]' });
      expect(probe).toHaveBeenCalledOnce();
      expect(existsSync(h.runtimeDir)).toBe(false);
    });
  });

  it('refuses local-full when private scratch staging fails', async () => {
    const probe = vi.fn(async () => true);
    await withLocalFullFixture({ probe }, async h => {
      writeFileSync(h.runtimeDir, 'fixture, not a directory');
      await h.expectRefusal({ agentId: 'claude', root: { filesystemRoot: h.site }, code: 'FILESYSTEM_POLICY_UNSUPPORTED',
        message: 'Local access could not be prepared for Claude Code: staging the private runtime folder failed. Check the workspace folder and try again. [FILESYSTEM_POLICY_UNSUPPORTED:STAGING_FAILED]' });
      expect(probe).toHaveBeenCalledOnce();
      expect(statSync(h.runtimeDir).isFile()).toBe(true);
    });
  });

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

type LocalFullFixtureOptions = {
  binary?: string;
  probe?: AgentRuntimePort['filesystem']['assertSupport'];
  override?: { slot: unknown };
};

function localFullFixture(site: string, { binary = 'claude', probe, override }: LocalFullFixtureOptions) {
  const executable = join(site, binary);
  writeFileSync(executable, 'fixture for CLI version metadata');
  const env = { PATH: '/bin', HOME: site };
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const runtime = agentRuntimeFixture({
    resolveModelForLaunch: fixtureLaunchModel,
    resolveAgentLaunch: () => ({ selectedPath: executable, pathResolvedPath: executable, configuredOverridePath: null,
      launchPath: executable, launchKind: 'selected', childPathPrepend: [], diagnostic: null }),
    applyAgentLaunchEnv: ({ env }) => env, ensureAgentCapabilities: async () => {},
    ...(probe ? { assertClaudeFilesystemSupport: probe } : {}),
  });
  const { localAccessProtection } = runtime.strategies.for({ def: claudeAgentDef });
  // Force malformed host bindings at the boundary to exercise fail-closed admission.
  const strategies = override ? { for: () => ({ localAccessProtection, filesystem: override.slot }) as AgentRuntimeStrategies } : runtime.strategies;
  const spawnChild = vi.fn(() => { throw new Error('unexpected spawn'); });
  const executor = createAgentExecutor({ lifecycle, hostEnv: env, runtime: runtimeFixture({ spawn: spawnChild }),
    agentRuntime: { ...runtime, strategies } });
  return {
    site, executable, runtimeDir: join(site, '.agent-runtime'),
    preflight: () => runtime.filesystem.localFullSupport({ agentId: 'claude', launchPath: executable, env }),
    expectRefusal: async ({ agentId, root, code, message }: {
      agentId: string; root: { filesystemRoot?: string }; code: string; message: string;
    }) => {
      const { run } = await lifecycle.start({ contextRef: 'local-full' });
      const result = executor.run({ runId: run.id, agentId, cwd: site, prompt: 'hello' }, {
        ...root, filesystemAccess: 'local-full', nativeToolAccess: true, nativeCapabilities: { userMcp: true },
        permissionMode: 'bypass', cliParity: true,
      });
      await expect(result).rejects.toMatchObject({ code, message });
      expect(spawnChild).not.toHaveBeenCalled();
      expect((await lifecycle.get({ runId: run.id }))?.state).toBe('failed');
    },
  };
}

async function withLocalFullFixture(options: LocalFullFixtureOptions, test: (h: ReturnType<typeof localFullFixture>) => Promise<void>) {
  const site = mkdtempSync(join(tmpdir(), 'executor-local-full-'));
  try {
    await test(localFullFixture(site, options));
  } finally {
    rmSync(site, { recursive: true, force: true });
  }
}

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
