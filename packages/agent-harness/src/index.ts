import type { AgentHarness, AgentHarnessOptions } from './contracts.js';
import { createAgentHarness as createOpenCodeAgent } from './opencode.js';

export type {
  AgentHarness, AgentHarnessBinding, AgentHarnessCredentials, AgentHarnessEngine, AgentHarnessEvent,
  AgentHarnessFactory, AgentHarnessMcpServer, AgentHarnessOptions, AgentHarnessProvider,
  AgentHarnessResult, AgentHarnessTool, AgentHarnessTurn,
} from './contracts.js';

/** The root installs and loads only the default engine. Use the Pi subpath for its opt-in peers. */
export function createAgentHarness(options: AgentHarnessOptions): AgentHarness {
  if (options.engine === 'pi') throw new Error('Import @jini-ai/agent-harness/pi to select Pi.');
  return createOpenCodeAgent(options);
}
