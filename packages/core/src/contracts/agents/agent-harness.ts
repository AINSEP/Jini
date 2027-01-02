import type { DeleteApprovalPort } from './delete-approval.js';
import type { AgentQuestionPort } from './questions.js';
import type { PersonalToolApprovalPort } from '../../personal-tool-approval.js';
import type { ToolSpendApproval } from '../../agent-tools.js';
import type { ApprovalCardsSettings } from '../../tool-call-approval.js';

export type AgentHarnessEngine = 'pi' | 'opencode';
export const defaultAgentHarnessEngine: AgentHarnessEngine = 'opencode';
export type AgentHarnessProvider = 'openai' | 'anthropic' | 'google' | 'openrouter' | 'openai-compatible';

export interface AgentHarnessCredentials {
  provider: AgentHarnessProvider;
  apiKey: string;
  model: string;
  baseUrl?: string;
  /** Set when the model can read images, or cannot. Unset leaves it to the engine's model catalog, if it has one. */
  imageInput?: boolean;
  /** Sent to the provider as the model's reasoning effort. Unset keeps the engine's default. */
  reasoningEffort?: string;
}

/** US dollars per million tokens. */
export interface AgentHarnessModelCost {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
}

export interface AgentHarnessBinding extends AgentHarnessCredentials {
  /** The model's price, for a cost limit. Unset uses the engine's model catalog where it has one. */
  modelCost?: AgentHarnessModelCost;
  engine?: AgentHarnessEngine;
  cwd?: string;
  loadUserConfig?: boolean;
  /** Exact tool names shown to OpenCode subagents (including server prefixes). Omit to inherit, [] for none. */
  subagentToolAllowlist?: readonly string[];
  deleteApproval?: DeleteApprovalPort;
  /** Asked before a tool call that pays or sends money. Without it such a call is refused. */
  spendApproval?: ToolSpendApproval;
  /** Asked before a tool call that sends or posts to other people. Without it such a call is refused. */
  personalToolApproval?: PersonalToolApprovalPort;
  /** Who is asked about a send. */
  principalId?: string;
  /** The host's approval card settings. Only the delete, payment and send switches apply here. */
  approvalCards?: ApprovalCardsSettings;
  /** Answers the agent's questions. Without it the agent is told that nobody can answer. */
  questions?: AgentQuestionPort;
  /** Where stored chat sessions live. A turn resumes one only when this and its `chatId` are set. */
  sessionDirectory?: string;
}

export interface AgentHarnessEvent {
  event: string;
  payload: Record<string, unknown>;
}

/** A file sent with a turn. `data` is base64. */
export interface AgentHarnessAttachment {
  name: string;
  mediaType: string;
  data: string;
}

export interface AgentHarnessTurn {
  prompt: string;
  /** The host's instructions, added to the engine's own system prompt. */
  systemPrompt?: string;
  /** Keep one engine session for this chat, so later turns still see its tool calls and results. */
  chatId?: string;
  /** Earlier messages. With a chat id they only seed a new or out-of-date session. */
  history?: readonly { role: 'user' | 'assistant'; content: string }[];
  runId?: string;
  /** Images and text files. One the model cannot take fails the turn with its name. */
  attachments?: readonly AgentHarnessAttachment[];
  signal?: AbortSignal;
  /** Both unset by default. A step is one model reply. */
  limits?: { maxSteps?: number; maxCostUsd?: number };
  onEvent?: (event: AgentHarnessEvent) => void;
}

export interface AgentHarnessResult {
  reason: 'done' | 'error' | 'cancelled';
  /**
   * Set when the turn stopped at one of its limits. `maxOutputTokens` comes with `done`: the model reached
   * its own output limit, so the last reply is cut off.
   */
  limit?: 'maxSteps' | 'maxCostUsd' | 'maxOutputTokens';
}

export interface AgentHarness {
  /** Run a turn without creating a user-level session. */
  run(turn: AgentHarnessTurn): Promise<AgentHarnessResult>;
  /** Close a managed process and its transport when the host is done with an instance. */
  dispose?(): Promise<void>;
}

/** A Node host supplies the engine to the daemon's request-bound BYOK turn. */
export type AgentHarnessFactory = (options: AgentHarnessBinding) => AgentHarness;
