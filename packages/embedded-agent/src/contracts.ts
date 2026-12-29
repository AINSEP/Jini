import type { McpServerConfig, ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { DeleteApprovalPort } from '@jini-ai/core/contracts/agents/live-chat-session';

export type EmbeddedEngine = 'pi' | 'opencode';
export type EmbeddedProvider = 'openai' | 'anthropic' | 'google' | 'openrouter' | 'openai-compatible';

export interface EmbeddedAgentOptions {
  provider: EmbeddedProvider;
  apiKey: string;
  model: string;
  baseUrl?: string;
  engine?: EmbeddedEngine;
  cwd?: string;
  /** Load installed user resources and trusted project resources. Defaults to true. */
  loadUserConfig?: boolean;
  tools?: readonly ToolDefinition[];
  mcpServers?: Readonly<Record<string, McpServerConfig>>;
  deleteApproval?: DeleteApprovalPort;
}

export interface EmbeddedAgentEvent {
  event: string;
  payload: Record<string, unknown>;
}

export interface EmbeddedTurn {
  prompt: string;
  history?: readonly { role: 'user' | 'assistant'; content: string }[];
  runId?: string;
  signal?: AbortSignal;
  onEvent?: (event: EmbeddedAgentEvent) => void;
}

export interface EmbeddedResult {
  reason: 'done' | 'error' | 'cancelled';
}

export interface EmbeddedAgent {
  /** Run a turn. All conversation state for this call stays in memory. */
  run(turn: EmbeddedTurn): Promise<EmbeddedResult>;
}
