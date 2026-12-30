import { defaultAgentHarnessEngine, type AgentHarness, type AgentHarnessFactory, type AgentHarnessEngine, type AgentHarnessProvider, type AgentHarnessTurn } from '@jini-ai/core/contracts/agents';
import type { DeleteApprovalPort } from '@jini-ai/core/contracts/agents/live-chat-session';
import { createAiTraceRecorder, type AiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import { orFallback } from '@jini-ai/core/errors/idioms';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { redactSecrets, redactValue } from '@jini-ai/core/redaction';
import { deleteApprovalBinding, runDeletePort, type DeleteSwitches } from '../agent-executor/live-chat/binding.js';
import type { RunLifecycle } from '../run-lifecycle.js';

export interface AgentHarnessByokOptions {
  createAgent: AgentHarnessFactory;
  engine?: AgentHarnessEngine;
  loadUserConfig?: boolean;
  readAgentBehavior?: (input: { runId: string }) => Promise<DeleteSwitches>;
  nativeDeleteApproval?: DeleteApprovalPort;
  traceSink?: AiTraceSink;
}

/** The authorized host supplies workspace and card-channel context for each request. */
export interface AgentHarnessByokRequest {
  byok: {
    protocol: AgentHarnessProvider;
    apiKey: string;
    model: string;
    baseUrl?: string;
  };
  messages: NonNullable<AgentHarnessTurn['history']>;
  runId: string;
  cwd: string;
  signal?: AbortSignal;
  approvals?: 'unattended' | DeleteApprovalPort;
  /** Supply when this turn is already registered with a daemon run lifecycle. */
  lifecycle?: RunLifecycle;
  /** Write the same event name and data as the chat's existing BYOK SSE stream. */
  send(event: string, payload: Record<string, unknown>): void;
}

const APPROVE_DELETES: DeleteApprovalPort = { requestApproval: async () => ({ approved: true }) };

/** Reports a failed read and answers as if no switch were on. */
function readDeleteSwitches(options: AgentHarnessByokOptions, runId: string): Promise<DeleteSwitches | undefined> {
  return orFallback<DeleteSwitches | undefined>({
    work: () => options.readAgentBehavior?.({ runId }), fallback: undefined, step: 'read the delete switches',
  }, { observe: ({ error, step }) => createConsoleLogger({ prefix: '' }).warn({ message: step }, { error }) });
}

/** Nobody can answer a card, so only "delete without asking" lets an unattended turn delete. */
async function unattendedPort(options: AgentHarnessByokOptions, request: AgentHarnessByokRequest) {
  // A failed read keeps the refusal.
  const behavior = await readDeleteSwitches(options, request.runId);
  if (!behavior?.allowDeleteWithoutAsking) return undefined;
  return runDeletePort(options.nativeDeleteApproval ?? APPROVE_DELETES, { agentBehavior: behavior });
}

async function approvalPort(options: AgentHarnessByokOptions, request: AgentHarnessByokRequest): Promise<DeleteApprovalPort | undefined> {
  if (request.approvals === 'unattended') return unattendedPort(options, request);
  const port = request.approvals ?? options.nativeDeleteApproval;
  if (port) {
    // A failed read keeps the card.
    const behavior = await readDeleteSwitches(options, request.runId);
    return deleteApprovalBinding(runDeletePort(port, { agentBehavior: behavior }), request.lifecycle, request.runId);
  }
  const behavior = await options.readAgentBehavior?.({ runId: request.runId });
  if (behavior?.allowDeleteWithoutApproval || behavior?.allowDeleteWithoutAsking) {
    return APPROVE_DELETES;
  }
  return undefined;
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
  const { model, apiKey, baseUrl, protocol } = request.byok;
  const deleteApproval = await approvalPort(options, request);
  return options.createAgent({
    provider: protocol, model, apiKey, engine, cwd: request.cwd,
    ...(baseUrl ? { baseUrl } : {}),
    ...(options.loadUserConfig === undefined ? {} : { loadUserConfig: options.loadUserConfig }),
    ...(deleteApproval ? { deleteApproval } : {}),
  });
}

function bindTurn(request: AgentHarnessByokRequest, prompt: ByokPrompt | undefined, report: AgentHarnessByokRequest['send']): AgentHarnessTurn {
  if (prompt?.role !== 'user' || !prompt.content.trim()) throw new Error('A user message is required.');
  return {
    prompt: prompt.content, history: request.messages.slice(0, -1), runId: request.runId,
    ...(request.signal ? { signal: request.signal } : {}),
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
    try {
      const turn = bindTurn(request, prompt, report);
      agent = await bindAgent(options, engine, request);
      const result = await agent.run(turn);
      reason = result.reason === 'done' ? 'stop' : result.reason;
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
    report('end', { reason });
  };
}
