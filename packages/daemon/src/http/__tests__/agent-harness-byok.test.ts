import { describe, expect, it, vi } from 'vitest';
import type { AgentHarnessFactory, AgentHarnessTurn } from '@jini-ai/core/contracts/agents';
import type { AiTraceEvent } from '@jini-ai/core/contracts/ai-trace';
import type { DeleteApprovalPort } from '@jini-ai/core/contracts/agents/live-chat-session';
import { DEFAULT_APPROVAL_CARDS } from '@jini-ai/core/settings';
import { createAgentHarnessByokTurn, type AgentHarnessByokRequest } from '../agent-harness-byok.js';

const apiKey = 'fake-key-for-agent-harness-daemon-tests';

function request() {
  return {
    byok: { protocol: 'openai-compatible', model: 'test-model', apiKey, baseUrl: 'http://localhost:9000/v1' },
    messages: [
      { role: 'assistant', content: 'Previous answer' },
      { role: 'user', content: 'Current prompt' },
    ],
    cwd: process.cwd(), runId: 'byok-test', send: vi.fn(),
  } satisfies AgentHarnessByokRequest;
}

describe('agent harness BYOK turns', () => {
  it('passes host and wire options to OpenCode by default and records sanitized traces and events', async () => {
    const traces: AiTraceEvent[] = [];
    const run = vi.fn(async (turn: AgentHarnessTurn) => {
      turn.onEvent?.({ event: 'agent', payload: { type: 'tool_use', id: 'tool-1', name: 'write', input: { content: apiKey } } });
      turn.onEvent?.({ event: 'agent', payload: { type: 'tool_result', toolUseId: 'tool-1', content: apiKey } });
      turn.onEvent?.({ event: 'agent', payload: { type: 'usage', usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 } } });
      return { reason: 'done' as const };
    });
    const createAgent = vi.fn(() => ({ run }));
    const handle = createAgentHarnessByokTurn({ createAgent, traceSink: { capture: 'full', record: event => traces.push(event) } });
    const input = request();
    await handle(input);
    expect(createAgent).toHaveBeenCalledWith({
      model: 'test-model', apiKey, provider: 'openai-compatible', engine: 'opencode', baseUrl: input.byok.baseUrl, cwd: input.cwd,
    });
    expect(run).toHaveBeenCalledWith(expect.objectContaining({
      prompt: 'Current prompt', history: [{ role: 'assistant', content: 'Previous answer' }], runId: input.runId,
    }));
    expect(input.send).toHaveBeenLastCalledWith('end', { reason: 'stop' });
    expect(traces.some(event => event.kind === 'tool_call')).toBe(true);
    expect(traces.at(-1)).toMatchObject({ kind: 'run_finished', outcome: 'succeeded' });
    expect(JSON.stringify(traces)).not.toContain(apiKey);
    expect(JSON.stringify(input.send.mock.calls)).not.toContain(apiKey);
  });

  it('passes the chat id and session directory to the agent each request creates', async () => {
    const run = vi.fn(async (_turn: AgentHarnessTurn) => ({ reason: 'done' as const }));
    const createAgent = vi.fn<AgentHarnessFactory>(() => ({ run }));
    const input = request();
    const attachments = [{ name: 'a.png', mediaType: 'image/png', data: 'AA==' }];
    await createAgentHarnessByokTurn({ createAgent, sessionDirectory: '/data/sessions' })({
      ...input, chatId: 'chat-1', attachments, byok: { ...input.byok, imageInput: true },
    });
    expect(createAgent.mock.calls[0]?.[0].imageInput).toBe(true);
    expect(run.mock.calls[0]?.[0].attachments).toEqual(attachments);
    expect(createAgent.mock.calls[0]?.[0].sessionDirectory).toBe('/data/sessions');
    expect(run.mock.calls[0]?.[0].chatId).toBe('chat-1');
  });

  it('uses an interactive card ahead of the saved waiver and refuses to pass either to unattended runs', async () => {
    const requestApproval = vi.fn(async () => ({ approved: false, reason: 'declined' }));
    const nativeDeleteApproval: DeleteApprovalPort = { requestApproval };
    const readAgentBehavior = vi.fn(async () => ({ allowDeleteWithoutApproval: true }));
    const createAgent = vi.fn<AgentHarnessFactory>(() => ({ run: async () => ({ reason: 'done' }) }));
    const handle = createAgentHarnessByokTurn({ createAgent, nativeDeleteApproval, readAgentBehavior });
    const input = request();
    await handle(input);
    await handle({ ...input, approvals: 'unattended' });
    const bound = createAgent.mock.calls[0]?.[0].deleteApproval;
    expect(bound).toBeDefined();
    const proposal = { mode: 'raw-command', command: 'rm file', cwd: input.cwd, reason: 'delete' } as const;
    const context = { workspaceRoot: input.cwd, signal: new AbortController().signal, turnId: input.runId };
    await expect(bound?.requestApproval(proposal, context)).resolves.toEqual({ approved: false, reason: 'declined' });
    expect(requestApproval).toHaveBeenCalledWith(proposal, context);
    expect(createAgent.mock.calls[1]?.[0].deleteApproval).toBeUndefined();
    expect(readAgentBehavior).not.toHaveBeenCalled();
  });

  it('passes the payment card and card settings to interactive turns only', async () => {
    const spendApproval = vi.fn(async () => true);
    const approvalCards = { ...DEFAULT_APPROVAL_CARDS, spending: false };
    const createAgent = vi.fn<AgentHarnessFactory>(() => ({ run: async () => ({ reason: 'done' }) }));
    const handle = createAgentHarnessByokTurn({ createAgent, readApprovalCards: async () => approvalCards });
    await handle({ ...request(), spendApproval });
    await handle({ ...request(), spendApproval, approvals: 'unattended' });
    expect(createAgent.mock.calls[0]?.[0]).toMatchObject({ spendApproval, approvalCards });
    expect(createAgent.mock.calls[1]?.[0].spendApproval).toBeUndefined();
  });

  it('passes the host system prompt to the turn', async () => {
    const run = vi.fn(async (_turn: AgentHarnessTurn) => ({ reason: 'done' as const }));
    await createAgentHarnessByokTurn({ createAgent: () => ({ run }) })({ ...request(), systemPrompt: 'Host instructions' });
    expect(run.mock.calls[0]?.[0].systemPrompt).toBe('Host instructions');
  });

  it('passes the card for messages to other people to interactive turns only', async () => {
    const approve = vi.fn(async () => ({ approved: true as const }));
    const createAgent = vi.fn<AgentHarnessFactory>(() => ({ run: async () => ({ reason: 'done' }) }));
    const handle = createAgentHarnessByokTurn({ createAgent, personalToolApproval: { approve } });
    await handle({ ...request(), principalId: 'owner-1' });
    await handle({ ...request(), approvals: 'unattended' });
    expect(createAgent.mock.calls[0]?.[0]).toMatchObject({ personalToolApproval: { approve }, principalId: 'owner-1' });
    expect(createAgent.mock.calls[1]?.[0].personalToolApproval).toBeUndefined();
  });

  it('honors the existing missing-card setting on interactive requests', async () => {
    const createAgent = vi.fn<AgentHarnessFactory>(() => ({ run: async () => ({ reason: 'done' }) }));
    const handle = createAgentHarnessByokTurn({
      createAgent, readAgentBehavior: async () => ({ allowDeleteWithoutApproval: true }),
    });
    const input = request();
    await handle(input);
    const proposal = { mode: 'targets', targets: [] } as const;
    const context = { workspaceRoot: input.cwd, signal: new AbortController().signal, turnId: input.runId };
    await expect(createAgent.mock.calls[0]?.[0].deleteApproval?.requestApproval(proposal, context)).resolves.toEqual({ approved: true });
  });

  it('forwards OpenCode selection and finalizes a sanitized engine error', async () => {
    const traces: AiTraceEvent[] = [];
    const createAgent = vi.fn(() => { throw new Error(`Unavailable engine ${apiKey}`); });
    const input = request();
    await createAgentHarnessByokTurn({
      createAgent, engine: 'opencode', traceSink: { keepsErrorText: true, record: event => traces.push(event) },
    })(input);
    expect(createAgent).toHaveBeenCalledWith(expect.objectContaining({ engine: 'opencode' }));
    expect(input.send).toHaveBeenCalledWith('agent', { type: 'error', message: expect.stringContaining('Unavailable engine') });
    expect(input.send).toHaveBeenLastCalledWith('end', { reason: 'error' });
    expect(traces.at(-1)).toMatchObject({ kind: 'run_finished', outcome: 'failed' });
    expect(JSON.stringify(traces)).not.toContain(apiKey);
    expect(JSON.stringify(input.send.mock.calls)).not.toContain(apiKey);
  });

  it('finishes the run with a sanitized error if the engine fails to shut down', async () => {
    const traces: AiTraceEvent[] = [];
    const input = request();
    await createAgentHarnessByokTurn({
      createAgent: () => ({
        run: async () => ({ reason: 'done' }),
        dispose: async () => { throw new Error(`Shutdown failed ${apiKey}`); },
      }),
      traceSink: { keepsErrorText: true, record: event => traces.push(event) },
    })(input);
    expect(input.send).toHaveBeenCalledWith('agent', { type: 'error', message: expect.stringContaining('Shutdown failed') });
    expect(input.send).toHaveBeenLastCalledWith('end', { reason: 'error' });
    expect(traces.at(-1)).toMatchObject({ kind: 'run_finished', outcome: 'failed' });
    expect(JSON.stringify(traces)).not.toContain(apiKey);
    expect(JSON.stringify(input.send.mock.calls)).not.toContain(apiKey);
  });
});
