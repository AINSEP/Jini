import type { McpServerConfig, ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { EmbeddedAgentBinding } from '@jini-ai/core/contracts/agents';

export type {
  EmbeddedAgent, EmbeddedAgentBinding, EmbeddedAgentEvent, EmbeddedAgentFactory, EmbeddedEngine,
  EmbeddedProvider, EmbeddedProviderCredentials, EmbeddedResult, EmbeddedTurn,
} from '@jini-ai/core/contracts/agents';

export interface EmbeddedAgentOptions extends EmbeddedAgentBinding {
  tools?: readonly ToolDefinition<any, any>[];
  mcpServers?: Readonly<Record<string, McpServerConfig>>;
}
