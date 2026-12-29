import type { DeleteApprovalPort } from './delete-approval.js';

export type EmbeddedEngine = 'pi' | 'opencode';
export type EmbeddedProvider = 'openai' | 'anthropic' | 'google' | 'openrouter' | 'openai-compatible';

export interface EmbeddedProviderCredentials {
  provider: EmbeddedProvider;
  apiKey: string;
  model: string;
  baseUrl?: string;
}

export interface EmbeddedAgentBinding extends EmbeddedProviderCredentials {
  engine?: EmbeddedEngine;
  cwd?: string;
  loadUserConfig?: boolean;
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
  /** Run a turn without creating a user-level session. */
  run(turn: EmbeddedTurn): Promise<EmbeddedResult>;
  /** Close a managed process and its transport when the host is done with an instance. */
  dispose?(): Promise<void>;
}

/** A Node host supplies the engine to the daemon's request-bound BYOK turn. */
export type EmbeddedAgentFactory = (options: EmbeddedAgentBinding) => EmbeddedAgent;
