import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { attachAcpSession } from '../session.js';
import type { AcpSessionController, AttachAcpSessionOptions } from '../session-types.js';

type Frame = Record<string, unknown>;
type Event = { event: string; payload: unknown };
const children = new Set<ChildProcess>();
const fixture = fileURLToPath(new URL('../../../../test-fixtures/acp-agent.mjs', import.meta.url));

function start({ scenario }: { scenario: string }, options: Omit<AttachAcpSessionOptions, 'child' | 'prompt' | 'send'> = {}) {
  const child = spawn(process.execPath, [fixture, scenario], { stdio: ['pipe', 'pipe', 'pipe'] });
  children.add(child);
  const events: Event[] = [];
  let receipts = '';
  let controller: AcpSessionController | undefined;
  child.stderr.on('data', chunk => { receipts += String(chunk); });
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => { children.delete(child); resolve({ code, signal }); });
  });
  controller = attachAcpSession({ child, prompt: 'hello agent', send: event => events.push(event) }, {
    stageTimeoutMs: 10_000, ...options,
    ...(scenario === 'cancel' ? { onPermissionRequest: () => {
      queueMicrotask(() => controller?.abort());
      return new Promise<never>(() => {});
    } } : {}),
  });
  return { controller, events, closed, frames: (): Frame[] => receipts.trim().split('\n').map(line => JSON.parse(line)) };
}

afterEach(async () => {
  await Promise.all([...children].map(child => new Promise<void>(resolve => {
    child.once('close', () => resolve());
    child.kill('SIGKILL');
  })));
});

describe('ACP over real subprocess pipes', () => {
  it.each(['resume', 'resume-only'])('negotiates session/resume when offered (%s)', async scenario => {
    const peer = start({ scenario }, { resumeSessionId: 'prior-session' });
    expect(await peer.closed).toEqual({ code: 0, signal: null });
    const frames = peer.frames();
    expect(frames.map(frame => frame.method)).toEqual(['initialize', 'session/resume', 'session/prompt']);
    expect(frames[1]?.params).toEqual({ cwd: process.cwd(), mcpServers: [], sessionId: 'prior-session' });
    expect(peer.controller.getDurableSessionId()).toBe('prior-session');
    expect(peer.controller.completedSuccessfully()).toBe(true);
  }, 15_000);

  it('uses advertised session/load when resume is absent', async () => {
    const peer = start({ scenario: 'load' }, { resumeSessionId: 'prior-session', coldStartContext: 'Full history\nhello agent' });
    expect(await peer.closed).toEqual({ code: 0, signal: null });
    expect(peer.frames().map(frame => frame.method)).toEqual(['initialize', 'session/load', 'session/prompt']);
    expect(peer.frames()[2]?.params).toMatchObject({ prompt: [{ type: 'text', text: 'hello agent' }] });
    expect(peer.controller.getDurableSessionId()).toBe('prior-session');
    expect(peer.controller.completedSuccessfully()).toBe(true);
  }, 15_000);

  it.each([{ resumeSessionId: null }, { resumeSessionId: 'prior-session' }])(
    'completes with the default model without unsupported requests (saved session: $resumeSessionId)',
    async ({ resumeSessionId }) => {
      const transcript = 'User: what is my codeword?\nAssistant: Fern.\nUser: hello agent';
      const peer = start({ scenario: 'unsupported' }, { resumeSessionId, model: 'chosen-model', coldStartContext: transcript });
      const exit = await peer.closed;
      const frames = peer.frames();
      expect(frames.map(frame => frame.method)).toEqual(['initialize', 'session/new', 'session/prompt']);
      expect(frames[2]?.params).toEqual({ sessionId: 'session-1', prompt: [{ type: 'text', text: resumeSessionId ? transcript : 'hello agent' }] });
      expect(exit).toEqual({ code: 0, signal: null });
      expect(peer.controller.getDurableSessionId()).toBe('session-1');
      expect(peer.controller.completedSuccessfully()).toBe(true);
      expect(peer.events.filter(event => event.event === 'error')).toEqual([]);
      const notices = peer.events.filter(event => ['warning', 'model_selection_unapplied'].includes(String((event.payload as Frame).label)));
      expect(notices).toEqual([
        ...(resumeSessionId ? [{ event: 'agent', payload: { type: 'status', label: 'warning',
          detail: 'This agent cannot reopen the saved session. Starting a new session.' } }] : []),
        { event: 'agent', payload: { type: 'status', label: 'model_selection_unapplied',
          detail: 'This agent does not support changing models. Using its default model.' } },
      ]);
      expect(peer.events).toContainEqual({ event: 'agent', payload: { type: 'status', label: 'model', model: 'old' } });
    }, 15_000,
  );

  it('reports a resume failure without prompting when the saved session cannot be restored and no full history was supplied', async () => {
    const peer = start({ scenario: 'unsupported' }, { resumeSessionId: 'prior-session' });
    await peer.closed;
    expect(peer.frames().map(frame => frame.method)).toEqual(['initialize']);
    expect(peer.controller.completedSuccessfully()).toBe(false);
    expect(peer.events).toContainEqual({ event: 'error', payload: expect.objectContaining({
      error: expect.objectContaining({ details: {
        kind: 'resume_failed', sessionId: 'prior-session', cause: { reason: 'load_session_unsupported' },
      } }),
    }) });
  }, 15_000);

  it('keeps the default model when the advertised model control returns method not found', async () => {
    const peer = start({ scenario: 'model-method-missing' }, { model: 'chosen-model' });
    expect(await peer.closed).toEqual({ code: 0, signal: null });
    expect(peer.frames().map(frame => frame.method)).toEqual([
      'initialize', 'session/new', 'session/set_config_option', 'session/prompt',
    ]);
    expect(peer.controller.completedSuccessfully()).toBe(true);
    expect(peer.events.filter(event => event.event === 'error')).toEqual([]);
    expect(peer.events).toContainEqual({ event: 'agent', payload: { type: 'status', label: 'model_selection_unapplied',
      detail: 'This agent does not support changing models. Using its default model.' } });
    expect(peer.events).toContainEqual({ event: 'agent', payload: { type: 'status', label: 'model', model: 'old' } });
  }, 15_000);

  it('cancels a pending permission, sends a cancel notification, then delivers EOF', async () => {
    const peer = start({ scenario: 'cancel' });
    expect(await peer.closed).toEqual({ code: 0, signal: null });
    expect(peer.frames().slice(-2)).toEqual([
      { jsonrpc: '2.0', id: 'permission-1', result: { outcome: { outcome: 'cancelled' } } },
      { jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: 'session-1' } },
    ]);
    expect(peer.controller.completedSuccessfully()).toBe(false);
    expect(peer.events.filter(event => event.event === 'error')).toEqual([]);
  }, 15_000);

  it('answers an unknown agent request so the peer can complete', async () => {
    const peer = start({ scenario: 'unknown' });
    expect(await peer.closed).toEqual({ code: 0, signal: null });
    expect(peer.frames().at(-1)).toEqual({ jsonrpc: '2.0', id: 'agent-request', error: {
      code: -32601, message: 'Method not found: fs/read_text_file',
    } });
    expect(peer.controller.completedSuccessfully()).toBe(true);
  }, 15_000);

  it('sets an advertised legacy model before sending the prompt', async () => {
    const peer = start({ scenario: 'legacy-model' }, { model: 'chosen-model' });
    const exit = await peer.closed;
    const frames = peer.frames();
    expect(frames.map(frame => frame.method)).toEqual(['initialize', 'session/new', 'session/set_model', 'session/prompt']);
    expect(frames[2]?.params).toEqual({ sessionId: 'session-1', modelId: 'chosen-model' });
    expect(exit).toEqual({ code: 0, signal: null });
    expect(peer.controller.completedSuccessfully()).toBe(true);
    expect(peer.events).toContainEqual({ event: 'agent', payload: { type: 'status', label: 'model', model: 'chosen-model' } });
  }, 15_000);

  it('prefers config options over legacy models and waits for the acknowledgement after an ID-free protocol error', async () => {
    const peer = start({ scenario: 'id-free-error' }, { model: 'chosen-model' });
    expect(await peer.closed).toEqual({ code: 0, signal: null });
    expect(peer.frames().map(frame => frame.method ?? frame.id)).toEqual([
      'initialize', 'session/new', 'session/set_config_option', 'barrier', 'session/prompt',
    ]);
    expect(peer.controller.completedSuccessfully()).toBe(true);
    expect(peer.events.filter(event => event.event === 'error')).toEqual([]);
  }, 15_000);

  it.each([
    ['usage-usd', { amount: 0.045, currency: 'USD' }],
    ['usage-credits', { amount: 0.045, currency: 'credits' }],
    ['usage-no-cost', undefined],
  ] as const)('preserves context and cumulative cost without inventing turn tokens (%s)', async (scenario, cost) => {
    const peer = start({ scenario });
    expect(await peer.closed).toEqual({ code: 0, signal: null });
    const usage = peer.events.filter(event => (event.payload as Frame).type === 'usage');
    expect(usage).toEqual([
      { event: 'agent', payload: { type: 'usage', usage: null,
        contextWindow: { used: 53000, size: 200000 },
        ...(cost ? { sessionCost: cost } : {}),
        ...(cost?.currency === 'USD' ? { cumulativeCostUsd: 0.045, costSessionId: 'session-1' } : {}),
      } },
      { event: 'agent', payload: { type: 'usage', usage: { input_tokens: 7, output_tokens: 2 }, inputSumsModelCalls: true, durationMs: expect.any(Number) } },
    ]);
    expect(peer.controller.completedSuccessfully()).toBe(true);
  }, 15_000);
});
