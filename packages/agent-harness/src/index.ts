import type { AgentHarness, AgentHarnessOptions } from './contracts.js';

export type {
  AgentHarness, AgentHarnessBinding, AgentHarnessCredentials, AgentHarnessEngine, AgentHarnessEvent,
  AgentHarnessFactory, AgentHarnessMcpServer, AgentHarnessOptions, AgentHarnessProvider,
  AgentHarnessResult, AgentHarnessTool, AgentHarnessTurn, AgentHarnessApprovalCard, AgentHarnessApprovalPolicy,
} from './contracts.js';
export { deleteAgentHarnessSession } from './sessions.js';
export { fetchModelCatalog, getModelInfo, listModels, type AgentModelInfo, type ModelCatalog } from './catalog.js';

/**
 * The root loads no engine: both engines' packages are optional, so the engine subpath is the opt-in.
 * @throws Always, naming the subpath to import and the packages to install for the selected engine.
 */
export function createAgentHarness(options: AgentHarnessOptions): AgentHarness {
  if (options.engine === 'pi') {
    throw new Error('Import @jini-ai/agent-harness/pi to select Pi, and install @earendil-works/pi-ai and @earendil-works/pi-coding-agent.');
  }
  throw new Error('Import @jini-ai/agent-harness/opencode to select OpenCode, and install @opencode-ai/sdk, @opencode-ai/plugin and opencode-ai.');
}
export { createModelCatalog } from './live-catalog.js';
