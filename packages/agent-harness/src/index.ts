import type { AgentHarness, AgentHarnessOptions } from './contracts.js';

export type {
  AgentHarness, AgentHarnessBinding, AgentHarnessCredentials, AgentHarnessEngine, AgentHarnessEvent,
  AgentHarnessFactory, AgentHarnessMcpServer, AgentHarnessOptions, AgentHarnessProvider,
  AgentHarnessResult, AgentHarnessTool, AgentHarnessTurn, AgentHarnessApprovalCard, AgentHarnessApprovalPolicy,
} from './contracts.js';
export { deleteAgentHarnessSession } from './sessions.js';
export { fetchModelCatalog, getModelInfo, listModels, type AgentModelInfo, type ModelCatalog } from './catalog.js';

/**
 * The root loads no engine, so a host that only needs types or model facts starts none.
 * @throws Always, naming the subpath to import for the selected engine, and the packages Pi needs.
 */
export function createAgentHarness(options: AgentHarnessOptions): AgentHarness {
  if (options.engine === 'pi') {
    throw new Error('Import @jini-ai/agent-harness/pi to select Pi, and install @earendil-works/pi-ai and @earendil-works/pi-coding-agent.');
  }
  throw new Error('Import @jini-ai/agent-harness/opencode to select OpenCode.');
}
export { createModelCatalog } from './live-catalog.js';
