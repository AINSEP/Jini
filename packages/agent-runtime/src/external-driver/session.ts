import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { ExternalDriverPort, RuntimeEnv } from '@jini-ai/core/contracts/agents';
import { mailbox } from './mailbox.js';
import { publishTicket } from './ticket.js';
import { runTools, type Turn } from './tools.js';

async function exchange(turn: Turn, inbox: ReturnType<typeof mailbox>): Promise<'completed'> {
  const { runId, prompt, system, signal } = turn;
  const tools = await runTools(turn);
  const messages: unknown[] = system ? [{ role: 'system', content: system }] : [];
  messages.push({ role: 'user', content: prompt });
  let results: unknown[] = [];
  while (true) {
    signal.throwIfAborted();
    const reply = await inbox.next({ runId, messages, tools: tools.catalog, results });
    signal.throwIfAborted();
    if (reply.text) await turn.onText(reply.text);
    if (!reply.calls) return 'completed';
    messages.push({ role: 'assistant', content: reply.text ?? '', calls: reply.calls });
    results = [];
    // Preserve ordering and let a human approval settle before the next call.
    for (const call of reply.calls) {
      const result = { role: 'tool', name: call.name, content: await tools.call(call) };
      results.push(result);
      messages.push(result);
    }
  }
}

async function serve(turn: Turn, env: RuntimeEnv, timeoutMs: number): ReturnType<ExternalDriverPort['run']> {
  const token = randomBytes(32).toString('hex');
  const inbox = mailbox(token);
  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, inbox.handle);
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), timeoutMs);
  const signal = AbortSignal.any([turn.signal, deadline.signal]);
  let remove: (() => Promise<void>) | undefined;
  try {
    signal.throwIfAborted();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing driver address');
    remove = await publishTicket(env, { port: address.port, token, runId: turn.runId });
    signal.throwIfAborted();
    // A host credential resolver or a pending approval may never return.
    const stopped = once(signal, 'abort').then(() => turn.signal.aborted ? 'cancelled' as const : 'timeout' as const);
    return await Promise.race([exchange({ ...turn, signal }, inbox), stopped]);
  } catch (error) {
    if (!signal.aborted) throw error;
    return turn.signal.aborted ? 'cancelled' : 'timeout';
  } finally {
    clearTimeout(timer);
    deadline.abort();
    server.close();
    server.closeAllConnections();
    await remove?.();
  }
}

export function createDriver(env: RuntimeEnv, timeoutMs = 300_000): ExternalDriverPort & { dispose(): void } {
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) throw new RangeError('Invalid externalDriverTimeoutMs');
  const shutdown = new AbortController();
  return {
    run: turn => serve({ ...turn, signal: AbortSignal.any([turn.signal, shutdown.signal]) }, env, timeoutMs),
    dispose: () => shutdown.abort(),
  };
}
