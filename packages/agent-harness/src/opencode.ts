import { checkEffort, createEffortCatalog, type EffortOptions } from './effort.js';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { afterSettled } from '@jini-ai/core/errors/idioms';
import { readProcessEnvironment } from '@jini-ai/platform/process';
import type { AgentHarness, AgentHarnessFactory, AgentHarnessOptions, AgentHarnessResult, AgentHarnessTurn } from './contracts.js';
import { prepareOpenCodeConfig } from './adapters/opencode/config.js';
import { bundledOpenCode, createOpenCodeHome, startOpenCode } from './adapters/opencode/process.js';
import { relayProvider, startRelay, type TurnSlot } from './adapters/opencode/relay.js';
import { runOpenCodeTurn } from './adapters/opencode/turn.js';
import { inChatSession } from './sessions.js';
import type { OpenCodeSnapshot } from './adapters/opencode/session.js';
import { scrubValue } from './stream-redaction.js';

export type {
  AgentHarness, AgentHarnessBinding, AgentHarnessCredentials, AgentHarnessEngine, AgentHarnessEvent,
  AgentHarnessFactory, AgentHarnessMcpServer, AgentHarnessOptions, AgentHarnessProvider,
  AgentHarnessResult, AgentHarnessTool, AgentHarnessTurn,
} from './contracts.js';
export { deleteAgentHarnessSession } from './sessions.js';
export { bundledOpenCode };

async function startEngine(options: EffortOptions, cwd: string, provider: ReturnType<typeof relayProvider>, signal: AbortSignal) {
  await checkEffort(options, signal);
  const env = options.env ?? readProcessEnvironment();
  const home = await createOpenCodeHome();
  const slot: TurnSlot = {};
  const relay = await startRelay(options, cwd, provider, undefined, slot).catch(async error => {
    await rm(home, { recursive: true, force: true });
    throw error;
  });
  try {
    const config = await prepareOpenCodeConfig(options, relay.config, home, cwd, env);
    const child = await startOpenCode({
      config, cwd, home, env, apiKey: options.apiKey, signal,
      ...(options.openCodeBinaryPath ? { binary: options.openCodeBinaryPath } : {}),
    });
    return {
      ...child,
      slot,
      async dispose() {
        try { await child.stop(); }
        finally {
          await relay.close();
          await rm(home, { recursive: true, force: true });
        }
      },
    };
  } catch (error) {
    await relay.close();
    await rm(home, { recursive: true, force: true });
    throw error;
  }
}

/** Runs the OpenCode installed with this package, unless `openCodeBinaryPath` names another. */
export function createAgentHarness(input: AgentHarnessOptions): AgentHarness {
  const options = { ...input, loadCatalog: createEffortCatalog(input.loadCatalog, input.provider) };
  const provider = relayProvider(options);
  const cwd = resolve(options.cwd ?? process.cwd());
  let active: Awaited<ReturnType<typeof startEngine>> | undefined;
  let queue = Promise.resolve();
  const lifetime = new AbortController();
  async function run(turn: AgentHarnessTurn): Promise<AgentHarnessResult> {
    const signal = turn.signal ? AbortSignal.any([turn.signal, lifetime.signal]) : lifetime.signal;
    if (signal.aborted) return { reason: 'cancelled' };
    try {
      if (active && !active.alive()) {
        await active.dispose();
        active = undefined;
      }
      active ??= await startEngine(options, cwd, provider, signal);
      const { client, target, slot } = active;
      return await inChatSession<OpenCodeSnapshot>({ options, engine: 'opencode', turn: { ...turn, signal } },
        (current, chat) => runOpenCodeTurn({ client, target, slot, options, cwd, turn: current, chat }));
    } catch (error) {
      if (signal.aborted) return { reason: 'cancelled' };
      const message = error instanceof Error ? error.message : 'OpenCode harness run failed.';
      turn.onEvent?.({ event: 'agent', payload: { type: 'error', message: scrubValue(message, options.apiKey) } });
      return { reason: 'error' };
    }
  }
  return {
    run(turn) {
      const current = queue.then(() => run(turn));
      queue = afterSettled({ promise: current });
      return current;
    },
    async dispose() {
      lifetime.abort();
      await queue;
      const server = active;
      active = undefined;
      await server?.dispose();
    },
  };
}

type BundledOpenCodeOptions = Pick<AgentHarnessOptions, 'mcpServers' | 'tools' | 'approvalPolicy' | 'env' | 'openCodeBinaryPath'>;

/**
 * Pass the result to createAgentHarnessByokTurn. Credentials and approval ports stay per turn.
 * @throws When no OpenCode program is installed for this platform and `openCodeBinaryPath` is unset.
 */
export function createBundledOpenCode(
  { mcpServers, tools, approvalPolicy, env, openCodeBinaryPath = bundledOpenCode() }: BundledOpenCodeOptions = {},
): { engine: 'opencode'; createAgent: AgentHarnessFactory } {
  return {
    engine: 'opencode',
    createAgent: binding => createAgentHarness({
      ...binding, engine: 'opencode', openCodeBinaryPath,
      ...(mcpServers && { mcpServers }),
      ...(tools && { tools }),
      ...(approvalPolicy && { approvalPolicy }),
      ...(env && { env }),
    }),
  };
}
