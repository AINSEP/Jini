import { loadClient } from './sdk.adapter.js';
import {
  bundledOpenCode, createOpenCodeHarness, type AgentHarnessFactory, type AgentHarnessOptions,
} from '@jini-ai/agent-harness/opencode/host';

export { bundledOpenCode };

/** Pass the result to createAgentHarnessByokTurn. Credentials and approval ports stay per turn. */
export function createBundledOpenCode(
  { mcpServers, tools, approvalPolicy }: Pick<AgentHarnessOptions, 'mcpServers' | 'tools' | 'approvalPolicy'> = {},
): { engine: 'opencode'; createAgent: AgentHarnessFactory } {
  const openCodeBinaryPath = bundledOpenCode();
  return {
    engine: 'opencode',
    createAgent: binding => createOpenCodeHarness({
      ...binding, engine: 'opencode', openCodeBinaryPath,
      ...(mcpServers && { mcpServers }),
      ...(tools && { tools }),
      ...(approvalPolicy && { approvalPolicy }),
    }, loadClient),
  };
}
