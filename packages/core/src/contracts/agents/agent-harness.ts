import type { DeleteApprovalPort } from './delete-approval.js';

export type AgentHarnessEngine = 'pi' | 'opencode';
export const defaultAgentHarnessEngine: AgentHarnessEngine = 'opencode';
export type AgentHarnessProvider = 'openai' | 'anthropic' | 'google' | 'openrouter' | 'openai-compatible';

export interface AgentHarnessCredentials {
  provider: AgentHarnessProvider;
  apiKey: string;
  model: string;
  baseUrl?: string;
}

export interface AgentHarnessBinding extends AgentHarnessCredentials {
  engine?: AgentHarnessEngine;
  cwd?: string;
  loadUserConfig?: boolean;
  deleteApproval?: DeleteApprovalPort;
  /** Where stored chat sessions live. A turn resumes one only when this and its `chatId` are set. */
  sessionDirectory?: string;
}

export interface AgentHarnessEvent {
  event: string;
  payload: Record<string, unknown>;
}

export interface AgentHarnessTurn {
  prompt: string;
  /** Keep one engine session for this chat, so later turns still see its tool calls and results. */
  chatId?: string;
  /** Earlier messages. With a chat id they only seed a new or out-of-date session. */
  history?: readonly { role: 'user' | 'assistant'; content: string }[];
  runId?: string;
  signal?: AbortSignal;
  onEvent?: (event: AgentHarnessEvent) => void;
}

export interface AgentHarnessResult {
  reason: 'done' | 'error' | 'cancelled';
}

export interface AgentHarness {
  /** Run a turn without creating a user-level session. */
  run(turn: AgentHarnessTurn): Promise<AgentHarnessResult>;
  /** Close a managed process and its transport when the host is done with an instance. */
  dispose?(): Promise<void>;
}

/** A Node host supplies the engine to the daemon's request-bound BYOK turn. */
export type AgentHarnessFactory = (options: AgentHarnessBinding) => AgentHarness;
