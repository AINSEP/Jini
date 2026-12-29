import type { EmbeddedAgentBinding } from '@jini-ai/core/contracts/agents';

export type {
  EmbeddedAgent, EmbeddedAgentBinding, EmbeddedAgentEvent, EmbeddedAgentFactory, EmbeddedEngine,
  EmbeddedProvider, EmbeddedProviderCredentials, EmbeddedResult, EmbeddedTurn,
} from '@jini-ai/core/contracts/agents';

type McpOptions = { enabled?: boolean; exposure?: 'direct' | 'deferred' | 'codemode' | 'hidden' };
export type EmbeddedMcpServer = McpOptions & (
  | { command: string; args?: string[]; env?: Record<string, string>; cwd?: string }
  | { url: string; headers?: Record<string, string> }
);

export interface EmbeddedTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  execute(input: Record<string, unknown>, context: { cwd: string; signal?: AbortSignal }): Promise<string>;
}

export interface EmbeddedAgentOptions extends EmbeddedAgentBinding {
  tools?: readonly EmbeddedTool[];
  mcpServers?: Readonly<Record<string, EmbeddedMcpServer>>;
  /** Native OpenCode executable, unpacked when an Electron host uses ASAR. */
  openCodeBinaryPath?: string;
}
