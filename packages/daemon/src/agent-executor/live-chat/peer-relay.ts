import { randomUUID } from 'node:crypto';
import { describeErrorForLog, redactSecrets } from '@jini-ai/core';
import type { LiveChatIdentity } from './identity.js';
import type { ResolvedLiveChats } from './options.js';
import { fencePeerMail, mayAcknowledge, peerDeliveryNotice, redactPeerText } from './peer-mail.js';
import type { PeerAddressState, PeerInboxMessage, PeerInboxPort } from './ports.js';

/** Saved messages waiting for one address's next owner turn. Older ones stay in the peer-turn store. */
export const PEER_QUEUE_LIMIT = 32;
const MAX_BACKOFF_MS = 60_000;
const SEEN_LIMIT = 256;

type Held = {
  /** The chat's address. `aliases` are older names that reach the same chat. */
  address: string;
  aliases: readonly string[];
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

/** Messages taken for one owner turn, kept until the turn is dispatched or given back. */
type Claim = { entry: Held; messages: PeerInboxMessage[] };

/** Record one message, queue it for the chat's next owner turn, and tell the sender it arrived (when allowed). */
async function accept({ live, inbox, logger, now }: RelayPorts, { address, entry, message }: { address: string; entry: Held; message: PeerInboxMessage }) {
  if (entry.seen.has(message.id)) return;
  const { workspaceId, principalId, chatId } = entry.chat;
  await live.record({ id: randomUUID(), chat: { workspaceId, principalId, chatId }, address: entry.address, plane: 'mailbox', mode: 'record-only',
    messageId: message.id, hops: message.hops, automatic: message.automatic, sender: message.sender, text: message.text, status: 'received',
    ...(entry.ownerRunId ? { ownerRunId: entry.ownerRunId } : {}), at: now() });
  entry.seen.add(message.id);
  if (entry.seen.size > SEEN_LIMIT) entry.seen.delete(entry.seen.values().next().value!);
  entry.queued.push(message);
  if (entry.queued.length > PEER_QUEUE_LIMIT) entry.queued.shift();
  if (mayAcknowledge(message)) {
    await Promise.resolve(inbox.send({ from: address, to: message.sender, text: redactPeerText(peerDeliveryNotice({ label: entry.label })),
      replyTo: message.id, automatic: true })).catch(() => logger.warn({ message: redactSecrets({ input: `The delivery notice to ${message.sender} could not be sent. The message itself was saved.` }) }));
  }
}

/**
 * A message between two chats this daemon holds for different principals. The daemon knows both
 * principals only for its own chats; a sender it does not hold (a terminal session) is not checked.
 */
function crossesPrincipals(held: ReadonlyMap<string, Held>, message: PeerInboxMessage, entry: Held) {
  const sender = held.get(message.sender);
  return !!sender && sender.chat.principalId !== entry.chat.principalId;
}

/** Accept every message for a held address, then acknowledge them per address. Mail for others stays unread. */
async function deliverMail(ports: RelayPorts & { held: Map<string, Held> }, messages: readonly PeerInboxMessage[]) {
  const acked = new Map<string, string[]>();
  for (const message of messages) {
    const entry = ports.held.get(message.recipient);
    if (!entry) continue;
    if (crossesPrincipals(ports.held, message, entry)) {
      ports.logger.warn({ message: redactSecrets({ input: `A peer message from ${message.sender} to ${message.recipient} was dropped: the two chats belong to different people.` }) });
    } else {
      await accept(ports, { address: message.recipient, entry, message });
    }
    acked.set(message.recipient, [...(acked.get(message.recipient) ?? []), message.id]);
  }
  await Promise.all([...acked].map(([address, ids]) => ports.inbox.ack({ address, ids })));
}

/**
 * Hold the chat's older names too. Best effort: a name that can not be held (another session holds it)
 * is dropped with a warning, so this relay never reads mail meant for that session.
 */
async function holdAliases({ inbox, logger, held }: Pick<RelayPorts, 'inbox' | 'logger'> & { held: Map<string, Held> }, { entry }: { entry: Held }) {
  for (const alias of entry.aliases) {
    try {
      await inbox.hold({ address: alias, state: entry.state });
    } catch {
      held.delete(alias);
      entry.aliases = entry.aliases.filter(name => name !== alias);
      logger.warn({ message: redactSecrets({ input: `The older peer address ${alias} could not be held, so peers that saved it can not reach this chat. Ask them to use ${entry.address} from list_peers.` }) });
    }
  }
}

/** End a run's claim. Unless it was delivered, its messages go back to the front of their chat's queue, when the chat is still held. */
function settleClaim({ held, claims }: { held: ReadonlyMap<string, Held>; claims: Map<string, Claim> }, { runId, delivered }: { runId: string; delivered: boolean }) {
  const claim = claims.get(runId);
  claims.delete(runId);
  if (!claim || delivered || held.get(claim.entry.address) !== claim.entry) return;
  claim.entry.queued = [...claim.messages, ...claim.entry.queued].slice(-PEER_QUEUE_LIMIT);
}

/** Give an address back to the inbox. Best effort: other processes share the store, and a busy store must not stop a chat from closing. */
async function releaseName({ inbox, logger }: Pick<RelayPorts, 'inbox' | 'logger'>, { address }: { address: string }) {
  try {
    await inbox.release({ address });
  } catch (error) {
    logger.warn({ message: redactSecrets({ input: `The peer address ${address} could not be released yet (${describeErrorForLog({ err: error })}). Peers may still see it for about a minute.` }) });
  }
}

/** Stop holding a chat's address and its aliases. @returns whether the address was held. */
async function forget({ inbox, logger, held }: Pick<RelayPorts, 'inbox' | 'logger'> & { held: Map<string, Held> }, { address }: { address: string }) {
  const entry = held.get(address);
  if (!entry) return false;
  for (const name of [entry.address, ...entry.aliases]) held.delete(name);
  await Promise.all([entry.address, ...entry.aliases].map(name => releaseName({ inbox, logger }, { address: name })));
  return true;
}

function newHeldEntry({ live, now }: { live: ResolvedLiveChats; now: number }, { address, chat, state, aliases }: {
  address: string; chat: LiveChatIdentity; state: PeerAddressState; aliases: readonly string[];
}): Held {
  const entry: Held = { address, aliases: aliases.filter(alias => alias !== address), chat, label: chat.label ?? chat.siteName ?? 'this chat',
    state, lastOwnerAt: now, ownerRunId: undefined, queued: [], seen: new Set<string>() };
  if (live.peerTurns?.pending) {
    for (const message of live.peerTurns.pending({ address })) {
      entry.seen.add(message.id);
      entry.queued.push(message);
    }
  }
  return entry;
}

function claimQueued({ claims }: { claims: Map<string, Claim> }, { entry, runId }: { entry: Held; runId: string }) {
  const messages = entry.queued.splice(0);
  if (messages.length) claims.set(runId, { entry, messages });
  return fencePeerMail({ messages });
}

function matchesChat(entry: Held, { chatId, principalId }: { chatId?: string | undefined; principalId?: string | undefined }) {
  return (!chatId || chatId === entry.chat.chatId) && (!principalId || principalId === entry.chat.principalId);
}

function isDormant(entry: Held, cutoff: number) {
  return entry.state === 'asleep' && entry.lastOwnerAt < cutoff;
}

function settleAndConfirm({ live, logger, held, claims }: { live: ResolvedLiveChats; logger: Logger; held: Map<string, Held>; claims: Map<string, Claim> },
  input: { runId: string; delivered: boolean }) {
  const claim = claims.get(input.runId);
  settleClaim({ held, claims }, input);
  if (claim && input.delivered) {
    try { live.peerTurns?.delivered?.({ address: claim.entry.address, ids: claim.messages.map(message => message.id) }); }
    catch { logger.warn({ message: 'Could not confirm peer delivery. Messages may repeat after restart.' }); }
  }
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
  /** Every name, primary and alias, maps to its chat's one entry. */
  const held = new Map<string, Held>();
  const claims = new Map<string, Claim>();
  const chats = () => [...new Set(held.values())];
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

  async function hold({ address, chat, state, aliases = [] }: { address: string; chat: LiveChatIdentity; state: PeerAddressState; aliases?: readonly string[] }) {
    if (closed) return;
    const existing = held.get(address);
    if (existing?.state === state) return;
    const entry: Held = existing ?? newHeldEntry({ live, now: now() }, { address, chat, state, aliases });
    await inbox.hold({ address, state });
    if (closed) {
      await releaseName({ inbox, logger }, { address });
      return;
    }
    entry.state = state;
    for (const name of [address, ...entry.aliases]) held.set(name, entry);
    await holdAliases({ inbox, logger, held }, { entry });
    schedule();
  }

  /** Mark a held address asleep after its process stopped. Unknown addresses are ignored. */
  async function sleep({ address }: { address: string }) {
    const entry = held.get(address);
    if (!entry || entry.state === 'asleep') return;
    await hold({ address, chat: entry.chat, state: 'asleep' });
  }

  async function release({ address }: { address: string }) {
    if (await forget({ inbox, logger, held }, { address }) && !held.size) schedule();
  }

  async function releaseWhere({ chatId, principalId }: { chatId?: string | undefined; principalId?: string | undefined }) {
    const matches = chats().filter(entry => matchesChat(entry, { chatId, principalId }));
    await Promise.all(matches.map(entry => release({ address: entry.address })));
  }

  async function expireDormant() {
    const cutoff = now() - live.dormantLeaseMs;
    const dormant = chats().filter(entry => isDormant(entry, cutoff));
    await Promise.all(dormant.map(entry => release({ address: entry.address })));
  }

  async function pollOnce() {
    await expireDormant();
    if (!held.size) return;
    await deliverMail({ live, inbox, logger, now, held }, await inbox.pendingFor({ addresses: [...held.keys()] }));
  }

  function poll(): Promise<void> {
    polling ??= pollOnce().then(() => { backoff = live.pollMs; }, () => {
      backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
      logger.warn({ message: redactSecrets({ input: `The peer mailbox could not be read. Retrying in ${Math.round(backoff / 1000)} s.` }) });
    }).finally(() => { polling = undefined; schedule(); });
    return polling;
  }

  /**
   * Take this address's saved peer messages for an owner turn, reading fresh mail first. They stay
   * claimed by the run until {@link settle}: given back unless the turn was dispatched.
   * @returns the fenced block to put before the owner's prompt, or '' when nothing is waiting.
   */
  async function drain({ address, runId }: { address: string; runId: string }): Promise<string> {
    const entry = held.get(address);
    if (!entry) return '';
    entry.lastOwnerAt = now();
    entry.ownerRunId = runId;
    await poll().catch(() => undefined);
    return claimQueued({ claims }, { entry, runId });
  }

  /** Release every address this relay holds. The inbox itself belongs to the host, which closes it. */
  async function close() {
    closed = true;
    cancelPoll?.();
    await polling;
    const addresses = [...held.keys()];
    held.clear();
    claims.clear();
    await Promise.all(addresses.map(address => releaseName({ inbox, logger }, { address })));
  }

  return { hold, sleep, release, releaseWhere, drain, poll, close, has: (address: string) => held.has(address),
    /** End a run's claim. `delivered`: its prompt reached the agent. Otherwise the messages wait for the next owner turn. */
    settle: (input: { runId: string; delivered: boolean }) => settleAndConfirm({ live, logger, held, claims }, input) };
}

export type PeerRelay = ReturnType<typeof createPeerRelay>;
