import type { AgentToolSideEffect } from '@jini-ai/core';
import type { AgentHarnessBinding } from '@jini-ai/core/contracts/agents';

export type {
  AgentHarness, AgentHarnessBinding, AgentHarnessEvent, AgentHarnessFactory, AgentHarnessEngine,
  AgentHarnessProvider, AgentHarnessCredentials, AgentHarnessResult, AgentHarnessTurn, AgentHarnessAttachment, AgentHarnessModelCost,
} from '@jini-ai/core/contracts/agents';

type McpOptions = { enabled?: boolean; exposure?: 'direct' | 'deferred' | 'codemode' | 'hidden' };
export type AgentHarnessMcpServer = McpOptions & (
  | { command: string; args?: string[]; env?: Record<string, string>; cwd?: string }
  | { url: string; headers?: Record<string, string> }
);

export interface AgentHarnessTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  /** `deletes-durable-state` and `spends-money` ask for a card. Otherwise the name and input decide. */
  sideEffects?: AgentToolSideEffect;
  execute(input: Record<string, unknown>, context: { cwd: string; signal?: AbortSignal }): Promise<string>;
}

export interface AgentHarnessOptions extends AgentHarnessBinding {
  tools?: readonly AgentHarnessTool[];
  mcpServers?: Readonly<Record<string, AgentHarnessMcpServer>>;
  /** Native OpenCode executable, unpacked when an Electron host uses ASAR. */
  openCodeBinaryPath?: string;
  /** The OpenCode process environment, instead of the host process's own. Pi runs inside the host process. */
  env?: NodeJS.ProcessEnv;
}
