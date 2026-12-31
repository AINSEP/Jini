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

export type AgentHarnessApprovalCard = 'delete' | 'spend' | 'send';

/**
 * The host's own approval rules, asked for calls Jini would run directly. Return a card to ask for one,
 * or `undefined` for none. It can only add a card: a call Jini already asks about is not passed here.
 * Shell and patch commands keep their own delete check.
 */
export type AgentHarnessApprovalPolicy = (
  required: { name: string; server: string; args: unknown; sideEffects?: AgentToolSideEffect | undefined },
  optional: { turnId: string; chatId?: string | undefined; cwd: string },
) => AgentHarnessApprovalCard | undefined | Promise<AgentHarnessApprovalCard | undefined>;

export interface AgentHarnessOptions extends AgentHarnessBinding {
  /** Reuse a host catalog when checking a requested reasoning effort. */
  loadCatalog?: () => Promise<import('./catalog.js').ModelCatalog>;
  approvalPolicy?: AgentHarnessApprovalPolicy;
  tools?: readonly AgentHarnessTool[];
  mcpServers?: Readonly<Record<string, AgentHarnessMcpServer>>;
  /** Native OpenCode executable, unpacked when an Electron host uses ASAR. */
  openCodeBinaryPath?: string;
  /** The OpenCode process environment, instead of the host process's own. Pi runs inside the host process. */
  env?: NodeJS.ProcessEnv;
}
