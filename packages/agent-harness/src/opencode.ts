import { loadClient } from './adapters/opencode/process.js';
import { createOpenCodeHarness, type AgentHarness, type AgentHarnessOptions } from './opencode-host.js';

export type {
  AgentHarness, AgentHarnessBinding, AgentHarnessCredentials, AgentHarnessEngine, AgentHarnessEvent,
  AgentHarnessFactory, AgentHarnessMcpServer, AgentHarnessOptions, AgentHarnessProvider,
  AgentHarnessResult, AgentHarnessTool, AgentHarnessTurn,
} from './contracts.js';
export { deleteAgentHarnessSession } from './sessions.js';

export { bundledOpenCode } from './adapters/opencode/process.js';

export function createAgentHarness(input: AgentHarnessOptions): AgentHarness {
  return createOpenCodeHarness(input, loadClient);
}
