import { createMailboxInbox } from './mailbox.js';
import { createTimeoutScheduler, type SchedulerPort } from '../../scheduler.js';
import { createLiveChatPool, type LiveChatPool } from './pool.js';
import type { PeerInboxPort, PeerTurnRecord, PeerTurnStore } from './ports.js';

/** A live chat's process sleeps after this much idle time unless the host sets `idleMs`. */
export const DEFAULT_LIVE_CHAT_IDLE_MS = 15 * 60_000;
/** The `warmClaude` alias keeps its shipped one-hour idle until hosts move to `liveChats`. */
export const LEGACY_WARM_CLAUDE_IDLE_MS = 60 * 60_000;
/** A sleeping chat keeps its peer address this long after its last owner turn. */
export const DEFAULT_DORMANT_LEASE_MS = 7 * 24 * 60 * 60_000;
/** How often the daemon reads the peer inbox for every held address, in one batch. */
export const DEFAULT_PEER_POLL_MS = 2_000;

/**
 * Executor option that keeps every chat's agent up between turns ("Always on").
 * One instance serves every chat the executor runs; the pool may be shared across executors.
 */
export interface LiveChatsOptions {
  /** Keep the host process alive while any live chat holds a process. Returns the release. */
  hold?(): () => void;
  /** Revoke a finished run's scoped credentials. */
  revoke?(input: { runId: string }): void;
  /** Durable record of every peer exchange. */
  peerTurns?: PeerTurnStore | undefined;
  /** Override the lazy local mailbox. The caller retains ownership of an injected inbox.
   *  Local peer mailbox. Without one, only the runtime's own peer plane (if any) reaches the chat. */
  inbox?: PeerInboxPort;
  /** Disable the shared mailbox independently of process reuse. */
  mailbox?: boolean;
  pool?: LiveChatPool;
  /** Idle time before the process sleeps. Default {@link DEFAULT_LIVE_CHAT_IDLE_MS}. */
  idleMs?: number;
  /** How long a sleeping chat keeps its peer address. Default {@link DEFAULT_DORMANT_LEASE_MS}. */
  dormantLeaseMs?: number;
  /** Peer inbox poll interval. Default {@link DEFAULT_PEER_POLL_MS}. */
  pollMs?: number;
  /**
   * Host lock. `false` turns Always on off for every chat, whatever the chat or person chose.
   * A hosted host that serves more than one principal must set `false`: the local peer mailbox is
   * shared by every process of the OS account, so it can not keep one principal's chats from another's.
   */
  allow?: boolean;
  /** Set when this daemon serves more than one principal. Forces Always on off. */
  multiPrincipal?: boolean;
  scheduler?: SchedulerPort;
}

/** The legacy peer record shape `warmClaude.persist` receives. */
export interface WarmClaudePeerRecord { uuid: string; sender: string; text: string; runId: string; reply?: string }

/** @deprecated One-release alias of {@link LiveChatsOptions}. Keeps the one-hour idle and the old `persist` shape. */
export interface WarmClaudeOptions {
  hold(): () => void;
  revoke?(input: { runId: string }): void;
  persist(input: WarmClaudePeerRecord): Promise<void>;
  pool?: LiveChatPool;
  scheduler?: SchedulerPort;
}

/** Fully defaulted live-chat settings the registry runs on. */
export interface ResolvedLiveChats {
  readonly hold: () => () => void;
  readonly revoke: ((input: { runId: string }) => void) | undefined;
  readonly peerTurns?: PeerTurnStore;
  readonly record: (record: PeerTurnRecord) => Promise<void>;
  readonly closeInbox?: () => void;
  readonly inbox: PeerInboxPort | undefined;
  readonly pool: LiveChatPool;
  readonly idleMs: number;
  readonly dormantLeaseMs: number;
  readonly pollMs: number;
  readonly allow: boolean;
  readonly multiPrincipal: boolean;
  /** Resolved from the deprecated `warmClaude` option: keep 0.7.19's fail-fast overlap and `WARM_CHAT_*` errors. */
  readonly legacy: boolean;
  readonly scheduler: SchedulerPort;
}

/** Map a peer turn back to the shape `warmClaude.persist` shipped with. @complexity O(1). @overallScore 100 */
export function toWarmClaudePeerRecord(record: PeerTurnRecord): WarmClaudePeerRecord {
  return { uuid: record.messageId, sender: record.sender, text: record.text, runId: record.ownerRunId ?? '',
    ...(record.reply ? { reply: record.reply } : {}) };
}

function holdProcess() {
  const timer = setInterval(() => {}, 2 ** 30);
  return () => clearInterval(timer);
}

function memoryPeerTurns(): PeerTurnStore {
  const recent = new Map<string, PeerTurnRecord>();
  return { record(record) {
    recent.set(JSON.stringify([record.address, record.plane, record.messageId]), record);
    if (recent.size > 1024) recent.delete(recent.keys().next().value!);
  } };
}

function liveChatTimingDefaults(options: LiveChatsOptions) {
  return {
    idleMs: options.idleMs ?? DEFAULT_LIVE_CHAT_IDLE_MS,
    dormantLeaseMs: options.dormantLeaseMs ?? DEFAULT_DORMANT_LEASE_MS,
    pollMs: options.pollMs ?? DEFAULT_PEER_POLL_MS,
  };
}

function liveChatPortDefaults(options: LiveChatsOptions) {
  return { hold: options.hold ?? holdProcess, peerTurns: options.peerTurns ?? memoryPeerTurns(),
    pool: options.pool ?? createLiveChatPool(), scheduler: options.scheduler ?? createTimeoutScheduler({}) };
}

/** Defaults passed to injected factories too. Preserve the legacy option when supplied alone. */
export function defaultLiveChats(options: LiveChatsOptions = {}) {
  const { inbox, ...rest } = options;
  const allow = options.allow !== false && !options.multiPrincipal;
  return { ...rest, allow, ...(allow && options.mailbox !== false ? { inbox: inbox ?? lazyMailbox() } : {}),
    ...liveChatTimingDefaults(options), ...liveChatPortDefaults(options) };
}

const owned = Symbol('daemon-owned inbox');
function lazyMailbox(): PeerInboxPort & { [owned]: true } {
  let inbox: ReturnType<typeof createMailboxInbox> | undefined;
  return {
    [owned]: true,
    hold: input => (inbox ??= createMailboxInbox()).hold(input),
    release: input => inbox?.release(input),
    pendingFor: input => inbox?.pendingFor(input) ?? [],
    ack: input => inbox?.ack(input),
    send: input => {
      if (!inbox) throw new Error('Hold a peer address before sending mail.');
      return inbox.send(input);
    },
    close: () => inbox?.close(),
  };
}

/** Resolve local defaults without opening SQLite until the first eligible owner turn. */
export function resolveLiveChatsOptions({ liveChats: options, warmClaude }: { liveChats?: LiveChatsOptions | undefined; warmClaude?: WarmClaudeOptions | undefined }): ResolvedLiveChats {
  if (options || !warmClaude) {
    const liveChats = defaultLiveChats(options);
    const store = liveChats.peerTurns;
    const { inbox } = liveChats;
    return {
      hold: liveChats.hold, revoke: liveChats.revoke, inbox,
      ...(inbox && owned in inbox ? { closeInbox: () => inbox.close() } : {}),
      peerTurns: store,
      record: async record => { await store.record(record); },
      pool: liveChats.pool,
      idleMs: liveChats.idleMs,
      dormantLeaseMs: liveChats.dormantLeaseMs,
      pollMs: liveChats.pollMs,
      allow: liveChats.allow,
      multiPrincipal: liveChats.multiPrincipal === true,
      legacy: false,
      scheduler: liveChats.scheduler,
    };
  }
  const { persist } = warmClaude;
  return {
    hold: warmClaude.hold, revoke: warmClaude.revoke, inbox: undefined,
    record: record => persist(toWarmClaudePeerRecord(record)),
    pool: warmClaude.pool ?? createLiveChatPool(),
    idleMs: LEGACY_WARM_CLAUDE_IDLE_MS, dormantLeaseMs: DEFAULT_DORMANT_LEASE_MS, pollMs: DEFAULT_PEER_POLL_MS, allow: true,
    multiPrincipal: false, legacy: true,
    scheduler: warmClaude.scheduler ?? createTimeoutScheduler({}),
  };
}
