import { randomUUID } from 'node:crypto';
import type { LiveChatIdentity } from './identity.js';
import type { ResolvedLiveChats } from './options.js';
import { fencePeerMail, mayAcknowledge, peerDeliveryNotice, redactPeerText } from './peer-mail.js';
import type { PeerAddressState, PeerInboxMessage, PeerInboxPort } from './ports.js';

/** Saved messages waiting for one address's next owner turn. Older ones stay in the peer-turn store. */
export const PEER_QUEUE_LIMIT = 32;
const MAX_BACKOFF_MS = 60_000;
const SEEN_LIMIT = 256;

type Held = {
  chat: LiveChatIdentity;
  label: string;
  state: PeerAddressState;
  lastOwnerAt: number;
  ownerRunId: string | undefined;
  queued: PeerInboxMessage[];
  seen: Set<string>;
};

type Logger = { warn(input: { message: string }): void };

type RelayPorts = { live: ResolvedLiveChats; inbox: PeerInboxPort; logger: Logger; now: () => number };

/** Record one message, queue it for the chat's next owner turn, and tell the sender it arrived (when allowed). */
async function accept({ live, inbox, logger, now }: RelayPorts, { address, entry, message }: { address: string; entry: Held; message: PeerInboxMessage }) {
  if (entry.seen.has(message.id)) return;
  const { workspaceId, principalId, chatId } = entry.chat;
  await live.record({ id: randomUUID(), chat: { workspaceId, principalId, chatId }, address, plane: 'mailbox', mode: 'record-only',
    messageId: message.id, sender: message.sender, text: message.text, status: 'received',
    ...(entry.ownerRunId ? { ownerRunId: entry.ownerRunId } : {}), at: now() });
  entry.seen.add(message.id);
  if (entry.seen.size > SEEN_LIMIT) entry.seen.delete(entry.seen.values().next().value!);
  entry.queued.push(message);
  if (entry.queued.length > PEER_QUEUE_LIMIT) entry.queued.shift();
  if (mayAcknowledge(message)) {
    await Promise.resolve(inbox.send({ from: address, to: message.sender, text: redactPeerText(peerDeliveryNotice({ label: entry.label })),
      replyTo: message.id, automatic: true })).catch(() => logger.warn({ message: `The delivery notice to ${message.sender} could not be sent. The message itself was saved.` }));
  }
}

/** Accept every message for a held address, then acknowledge them per address. Mail for others stays unread. */
async function deliverMail(ports: RelayPorts & { held: Map<string, Held> }, messages: readonly PeerInboxMessage[]) {
  const acked = new Map<string, string[]>();
  for (const message of messages) {
    const entry = ports.held.get(message.recipient);
    if (!entry) continue;
    await accept(ports, { address: message.recipient, entry, message });
    acked.set(message.recipient, [...(acked.get(message.recipient) ?? []), message.id]);
  }
  await Promise.all([...acked].map(([address, ids]) => ports.inbox.ack({ address, ids })));
}

/**
 * Holds every live chat's peer address on the host's {@link PeerInboxPort}, polls all of them in one
 * batch, records each message, acknowledges it and queues it for the chat's next owner turn
 * (record-only delivery, for every runtime). Leases are kept across sleep until the chat is closed,
 * Always on is turned off, or the chat has had no owner turn for `dormantLeaseMs`.
 */
export function createPeerRelay({ live, inbox, logger, now = Date.now }: {
  live: ResolvedLiveChats; inbox: PeerInboxPort; logger: Logger; now?: () => number;
}) {
  const held = new Map<string, Held>();
  let cancelPoll: (() => void) | undefined;
  let backoff = live.pollMs;
  let polling: Promise<void> | undefined;
  let closed = false;

  function schedule() {
    cancelPoll?.();
    cancelPoll = undefined;
    if (closed || !held.size) return;
    cancelPoll = live.scheduler.schedule({ delayMs: backoff, callback: () => { cancelPoll = undefined; void poll(); } });
  }

  async function hold({ address, chat, state }: { address: string; chat: LiveChatIdentity; state: PeerAddressState }) {
    if (closed) return;
    const entry = held.get(address);
    if (entry?.state === state) return;
    await inbox.hold({ address, state });
    if (entry) entry.state = state;
    else held.set(address, { chat, label: chat.label ?? chat.siteName ?? 'this chat', state, lastOwnerAt: now(), ownerRunId: undefined, queued: [], seen: new Set() });
    schedule();
  }

  /** Mark a held address asleep after its process stopped. Unknown addresses are ignored. */
  async function sleep({ address }: { address: string }) {
    const entry = held.get(address);
    if (!entry || entry.state === 'asleep') return;
    await hold({ address, chat: entry.chat, state: 'asleep' });
  }

  async function release({ address }: { address: string }) {
    if (!held.delete(address)) return;
    await inbox.release({ address });
    if (!held.size) schedule();
  }

  async function releaseWhere({ chatId, principalId }: { chatId?: string | undefined; principalId?: string | undefined }) {
    const matches = [...held].filter(([, entry]) => (!chatId || chatId === entry.chat.chatId) && (!principalId || principalId === entry.chat.principalId));
    await Promise.all(matches.map(([address]) => release({ address })));
  }

  async function expireDormant() {
    const cutoff = now() - live.dormantLeaseMs;
    const dormant = [...held].filter(([, entry]) => entry.state === 'asleep' && entry.lastOwnerAt < cutoff);
    await Promise.all(dormant.map(([address]) => release({ address })));
  }

  async function pollOnce() {
    await expireDormant();
    if (!held.size) return;
    await deliverMail({ live, inbox, logger, now, held }, await inbox.pendingFor({ addresses: [...held.keys()] }));
  }

  function poll(): Promise<void> {
    polling ??= pollOnce().then(() => { backoff = live.pollMs; }, () => {
      backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
      logger.warn({ message: `The peer mailbox could not be read. Retrying in ${Math.round(backoff / 1000)} s.` });
    }).finally(() => { polling = undefined; schedule(); });
    return polling;
  }

  /**
   * Take this address's saved peer messages for an owner turn, reading fresh mail first.
   * @returns the fenced block to put before the owner's prompt, or '' when nothing is waiting.
   */
  async function drain({ address, runId }: { address: string; runId: string }): Promise<string> {
    const entry = held.get(address);
    if (!entry) return '';
    entry.lastOwnerAt = now();
    entry.ownerRunId = runId;
    await poll().catch(() => undefined);
    const messages = entry.queued.splice(0);
    return fencePeerMail({ messages });
  }

  /** Release every address this relay holds. The inbox itself belongs to the host, which closes it. */
  async function close() {
    closed = true;
    cancelPoll?.();
    const addresses = [...held.keys()];
    held.clear();
    await Promise.all(addresses.map(address => inbox.release({ address })));
  }

  return { hold, sleep, release, releaseWhere, drain, poll, close, has: (address: string) => held.has(address) };
}

export type PeerRelay = ReturnType<typeof createPeerRelay>;
