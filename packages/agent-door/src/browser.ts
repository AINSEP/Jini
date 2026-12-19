import type { ChatObserver, ObservedChatPane } from '@jini-ai/core/contracts/site/chat-core';
import { approvalRouter } from './approvals.js';
import type { ApprovalSource, ChatReceipt, DoorBinding, DoorChat, DoorReply, DoorRequest } from './contracts.js';
import { createSession } from './session.js';

export type * from './contracts.js';
export { fromChatTransport, type ChatContext } from './chat-transport.js';
export { createRunObserver, type RunObserver } from './run-observer.js';

/** Observe the pane's own guarded send. Reserve a single synchronous start on that
 * exact pane, never the next arbitrary run with matching prompt or conversation. */
export function observeChatPanes(): DoorChat & { observer: ChatObserver } {
  // A new pane may have no host conversation until its first send is accepted.
  const panes = new Map<ObservedChatPane, string>();
  const idOf = (pane: ObservedChatPane) => pane.conversationId() ?? panes.get(pane)!;
  const reservations = new Map<ObservedChatPane, (receipt: ChatReceipt) => void>();
  const session = createSession(async input => {
    const matches = [...panes.keys()].filter(pane => input.conversationId === undefined || idOf(pane) === input.conversationId);
    const pane = matches[0];
    if (!pane || matches.length !== 1) throw new Error('Expected exactly one matching chat pane');
    let accepted: ChatReceipt | undefined;
    reservations.set(pane, receipt => { accepted = receipt; });
    let send: Promise<void>;
    try { send = pane.sendPrompt(input.text); }
    finally { reservations.delete(pane); }
    await send;
    if (!accepted) throw new Error('The pane did not accept a new run');
    return accepted;
  }, () => [...panes.keys()].map(idOf));
  const observer: ChatObserver = {
    mount(pane) {
      panes.set(pane, pane.conversationId() ?? crypto.randomUUID());
      return () => { panes.delete(pane); };
    },
    start(run) {
      const accept = run.pane && reservations.get(run.pane);
      if (run.pane) reservations.delete(run.pane);
      const pane = run.pane;
      return session.begin(run, receipt => {
        if (pane && panes.has(pane)) panes.set(pane, receipt.conversationId);
        accept?.(receipt);
      }, () => pane && panes.get(pane));
    },
  };
  return { ...session.chat, observer, close() { panes.clear(); session.chat.close(); } };
}

/** Serve the chat operations on a renderer binding. Each long poll runs independently
 * of subsequent requests. The owner closes the channel on navigation or teardown. */
export async function serveDoorChat(binding: DoorBinding, chat: DoorChat, sources: readonly ApprovalSource[] = []): Promise<void> {
  const approvals = approvalRouter(sources, false);
  let stopped = false;
  const closed = new Promise<void>((resolve, reject) => {
    async function listen() {
      while (true) {
        const request = await binding({ kind: 'next' });
        if (stopped || request.kind === 'closed') return;
        if (request.kind !== 'call') throw new Error('Unexpected door response');
        void dispatchChat(chat, request, approvals).then(binding).catch(reject);
      }
    }
    void listen().then(resolve, reject);
  });
  try { await closed; }
  finally { stopped = true; chat.close(); }
}

async function dispatchChat(chat: DoorChat, request: DoorRequest, approvals: ReturnType<typeof approvalRouter>): Promise<DoorReply> {
  const { id, tool } = request;
  try {
    switch (request.tool) {
      case 'approvals.list': {
        const { runId } = request.input;
        const cards = await approvals.list();
        return { kind: 'result', id, tool: request.tool, output: cards.filter(card => !runId || card.runId === runId) };
      }
      case 'approvals.answer': return { kind: 'result', id, tool: request.tool,
        output: await approvals.answer(request.input, request.isolatedTest === true) };
      case 'chat.list': return { kind: 'result', id, tool: request.tool, output: await chat.list() };
      case 'chat.send': return { kind: 'result', id, tool: request.tool, output: await chat.send(request.input) };
      case 'chat.read': return { kind: 'result', id, tool: request.tool, output: await chat.read(request.input) };
      case 'chat.stop': return { kind: 'result', id, tool: request.tool, output: await chat.stop(request.input) };
      default: return { kind: 'error', id, message: 'Unsupported door operation' };
    }
  } catch {
    // Transport exceptions may include host-private data.
    return { kind: 'error', id, message: tool + ' failed' };
  }
}
export { createApprovalRegistry, mergeApprovalSources, type ApprovalRegistry, type MergedApprovals } from './approvals.js';
export * from './card-adapters.js';
