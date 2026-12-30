import { defaultAgentHarnessEngine, type AgentHarness, type AgentHarnessFactory, type AgentHarnessEngine, type AgentHarnessProvider, type AgentHarnessModelCost, type AgentQuestionPort, type AgentHarnessTurn } from '@jini-ai/core/contracts/agents';
import type { DeleteApprovalPort } from '@jini-ai/core/contracts/agents/live-chat-session';
import { createAiTraceRecorder, type AiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import { redactSecrets, redactValue } from '@jini-ai/core/redaction';
import type { PersonalToolApprovalPort, ToolSpendApproval } from '@jini-ai/core';
import type { AgentBehaviorSettings, ApprovalCardsSettings } from '@jini-ai/core/settings';
import { deleteApprovalBinding } from '../agent-executor/live-chat/binding.js';
import { duringApprovalWait } from '../agent-executor/live-chat/personal-tools.js';
import type { RunLifecycle } from '../run-lifecycle.js';

export interface AgentHarnessByokOptions {
  createAgent: AgentHarnessFactory;
  engine?: AgentHarnessEngine;
  loadUserConfig?: boolean;
  /** Where stored chat sessions live. Requests with a `chatId` then keep one engine session per chat. */
  sessionDirectory?: string;
  readAgentBehavior?: (input: { runId: string }) => Promise<Pick<AgentBehaviorSettings, 'allowDeleteWithoutApproval'>>;
  nativeDeleteApproval?: DeleteApprovalPort;
  /** The card for messages and posts to other people. Not used by unattended runs, which are refused. */
  personalToolApproval?: PersonalToolApprovalPort;
  /** The host's approval card settings, for its delete, payment and send switches. */
  readApprovalCards?: (input: { runId: string }) => Promise<ApprovalCardsSettings>;
  traceSink?: AiTraceSink;
}

/** The authorized host supplies workspace and card-channel context for each request. */
export interface AgentHarnessByokRequest {
  byok: {
    protocol: AgentHarnessProvider;
    apiKey: string;
    model: string;
    baseUrl?: string;
    /** True when the selected model reads images. */
    imageInput?: boolean;
    /** The model's price, for a cost limit. */
    modelCost?: AgentHarnessModelCost;
    reasoningEffort?: string;
  };
  messages: NonNullable<AgentHarnessTurn['history']>;
  runId: string;
  chatId?: string;
  /** The host's instructions for the model. */
  systemPrompt?: string;
  /** Who is asked about a send. */
  principalId?: string;
  /** Files sent with the latest user message. */
  attachments?: AgentHarnessTurn['attachments'];
  cwd: string;
  /** Optional maximum steps and cost for this turn. */
  limits?: AgentHarnessTurn['limits'];
  signal?: AbortSignal;
  approvals?: 'unattended' | DeleteApprovalPort;
  /** Asked before a tool call that pays or sends money. Not used by unattended runs, which are refused. */
  spendApproval?: ToolSpendApproval;
  /** Shows the agent's questions to the user. Not used by unattended runs. */
  questions?: AgentQuestionPort;
  /** Supply when this turn is already registered with a daemon run lifecycle. */
  lifecycle?: RunLifecycle;
  /** Write the same event name and data as the chat's existing BYOK SSE stream. */
  send(event: string, payload: Record<string, unknown>): void;
}

async function approvalPort(options: AgentHarnessByokOptions, request: AgentHarnessByokRequest): Promise<DeleteApprovalPort | undefined> {
  if (request.approvals === 'unattended') return undefined;
  const port = request.approvals ?? options.nativeDeleteApproval;
  if (port) return deleteApprovalBinding(port, request.lifecycle, request.runId);
  const behavior = await options.readAgentBehavior?.({ runId: request.runId });
  if (behavior?.allowDeleteWithoutApproval) return { requestApproval: async () => ({ approved: true }) };
  return undefined;
}

/** An unattended run has nobody to answer a card or a question. */
function attendedPorts(options: AgentHarnessByokOptions, request: AgentHarnessByokRequest) {
  if (request.approvals === 'unattended') return {};
  const { spendApproval, questions } = request;
  return {
    ...(options.personalToolApproval ? { personalToolApproval: sendBinding(options.personalToolApproval, request) } : {}),
    ...(spendApproval ? { spendApproval: spendBinding(spendApproval, request) } : {}),
    ...(questions ? { questions } : {}),
  };
}

async function cardPorts(options: AgentHarnessByokOptions, request: AgentHarnessByokRequest) {
  const deleteApproval = await approvalPort(options, request);
  const approvalCards = await options.readApprovalCards?.({ runId: request.runId });
  return {
    ...(deleteApproval ? { deleteApproval } : {}),
    ...(request.principalId ? { principalId: request.principalId } : {}),
    ...(approvalCards ? { approvalCards } : {}),
    ...attendedPorts(options, request),
  };
}

/** The run shows as waiting for approval while the payment card is open. */
function spendBinding(ask: ToolSpendApproval, { lifecycle, runId }: AgentHarnessByokRequest): ToolSpendApproval {
  if (!lifecycle) return ask;
  return input => duringApprovalWait({ lifecycle }, runId, input.signal, () => ask(input));
}

/** The run shows as waiting for approval while the send card is open. */
function sendBinding(port: PersonalToolApprovalPort, { lifecycle, runId }: AgentHarnessByokRequest): PersonalToolApprovalPort {
  if (!lifecycle) return port;
  return { approve: (call, context) => duringApprovalWait({ lifecycle }, runId, context.signal, () => port.approve(call, context)) };
}

type ByokReason = 'stop' | 'error' | 'cancelled';
type ByokPrompt = NonNullable<AgentHarnessTurn['history']>[number];
const traceOutcome = { stop: 'succeeded', error: 'failed', cancelled: 'cancelled' } as const;

function observeTurn(options: AgentHarnessByokOptions, engine: AgentHarnessEngine, request: AgentHarnessByokRequest,
  prompt: ByokPrompt | undefined) {
  const { model, apiKey, protocol } = request.byok;
  const masking = { policy: 'exact-only' as const, exactSecrets: [apiKey] };
  const trace = options.traceSink && createAiTraceRecorder({
    sink: options.traceSink, runId: request.runId, agentId: engine,
  }, { provider: protocol, model: redactSecrets({ input: model }, masking), exactSecrets: [apiKey] });
  trace?.start({ input: prompt?.content ? redactSecrets({ input: prompt.content }, masking) : null });
  return {
    report(event: string, payload: Record<string, unknown>) {
      const safe = redactValue({ value: payload }, masking) as Record<string, unknown>;
      if (event === 'agent') trace?.observe(safe);
      request.send(event, safe);
    },
    finish(reason: ByokReason) {
      trace?.finish({ outcome: traceOutcome[reason] });
    },
  };
}

async function bindAgent(options: AgentHarnessByokOptions, engine: AgentHarnessEngine, request: AgentHarnessByokRequest) {
  const { model, apiKey, baseUrl, protocol, imageInput, modelCost, reasoningEffort } = request.byok;
  return options.createAgent({
    provider: protocol, model, apiKey, engine, cwd: request.cwd,
    ...(baseUrl ? { baseUrl } : {}),
    ...(imageInput === undefined ? {} : { imageInput }),
    ...(modelCost ? { modelCost } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(options.loadUserConfig === undefined ? {} : { loadUserConfig: options.loadUserConfig }),
    ...(options.sessionDirectory ? { sessionDirectory: options.sessionDirectory } : {}),
    ...await cardPorts(options, request),
  });
}

/** The request's optional turn settings, passed only when the host supplied them. */
function turnOptions({ signal, chatId, systemPrompt, attachments, limits }: AgentHarnessByokRequest) {
  return {
    ...(signal ? { signal } : {}),
    ...(chatId ? { chatId } : {}),
    ...(systemPrompt ? { systemPrompt } : {}),
    ...(attachments ? { attachments } : {}),
    ...(limits ? { limits } : {}),
  };
}

function bindTurn(request: AgentHarnessByokRequest, prompt: ByokPrompt | undefined, report: AgentHarnessByokRequest['send']): AgentHarnessTurn {
  // A message can be only its files.
  if (prompt?.role !== 'user' || !(prompt.content.trim() || request.attachments?.length)) throw new Error('A user message is required.');
  return {
    prompt: prompt.content, history: request.messages.slice(0, -1), runId: request.runId,
    ...turnOptions(request),
    onEvent: ({ event, payload }) => report(event, payload),
  };
}

/** Compose into the host's existing Use API handler after auth, credential and workspace resolution. */
export function createAgentHarnessByokTurn(options: AgentHarnessByokOptions) {
  const engine = options.engine ?? defaultAgentHarnessEngine;
  return async (request: AgentHarnessByokRequest) => {
    const prompt = request.messages.at(-1);
    const { report, finish } = observeTurn(options, engine, request, prompt);
    let reason: ByokReason = 'error';
    let agent: AgentHarness | undefined;
    let stoppedAt: { limit?: string } = {};
    try {
      const turn = bindTurn(request, prompt, report);
      agent = await bindAgent(options, engine, request);
      const result = await agent.run(turn);
      reason = result.reason === 'done' ? 'stop' : result.reason;
      if (result.limit) stoppedAt = { limit: result.limit };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Agent harness turn failed.';
      report('agent', { type: 'error', message });
    } finally {
      try {
        await agent?.dispose?.();
      } catch (error) {
        reason = 'error';
        const message = error instanceof Error ? error.message : 'Agent harness shutdown failed.';
        report('agent', { type: 'error', message });
      }
      finish(reason);
    }
    report('end', { reason, ...stoppedAt });
  };
}
