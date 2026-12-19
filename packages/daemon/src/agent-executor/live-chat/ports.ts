/** The daemon owns local mailbox storage. Hosts can inject compatible ports. */

/** Whether a held address has a running agent process behind it. Peers see it in `list_peers`. */
export type PeerAddressState = 'awake' | 'asleep';

/** One unread message for an address this daemon holds. The port validated it on read. */
export interface PeerInboxMessage {
  /** The mailbox row id. Pass it back to `ack` once the message is saved in the chat. */
  readonly id: string;
  /** The held address the message was sent to. */
  readonly recipient: string;
  readonly sender: string;
  readonly text: string;
  /** 1..4. A message at the cap can not be answered. */
  readonly hops: number;
  /** True for an automatic delivery notice. The daemon never answers one, so two chats can not ping-pong. */
  readonly automatic: boolean;
}

/**
 * The daemon-side view of a peer mailbox. One instance serves every chat in the daemon:
 * leases share one handle and one heartbeat, and `pendingFor` reads every held address in one batch.
 * Methods may be synchronous or return promises.
 */
export interface PeerInboxPort {
  /** Take the address's lease, or keep it and update its state. Idempotent. A lease held by another
   * process is refused with an error whose message names the conflict. */
  hold(input: { address: string; state: PeerAddressState }): void | Promise<void>;
  /** Drop the address's lease. New mail to it is refused as offline. Unknown addresses are ignored. */
  release(input: { address: string }): void | Promise<void>;
  /** Unacknowledged mail for the given held addresses, oldest first, at most `perRecipient` (default 8) for each.
   * Rows that fail validation (empty or over 4096 characters, a bad sender name, hops outside 1..4) are dropped. */
  pendingFor(input: { addresses: readonly string[]; perRecipient?: number }): readonly PeerInboxMessage[] | Promise<readonly PeerInboxMessage[]>;
  /** Mark messages as delivered into the chat, so no agent or transcript reads them again. */
  ack(input: { address: string; ids: readonly string[] }): void | Promise<void>;
  /** Send from a held address. `automatic` marks a delivery notice that must never be answered. */
  send(input: { from: string; to: string; text: string; replyTo?: string; automatic?: boolean }): { id: string; hops: number } | Promise<{ id: string; hops: number }>;
  /** Release every lease and close the handle. */
  close(): void | Promise<void>;
}

/** Where a peer message reached the chat. */
export type PeerTurnPlane = 'mailbox' | 'native';

/**
 * One peer exchange, recorded under its own id rather than under the last owner run.
 * `ownerRunId` is context only (the owner turn that was current when the peer spoke), not attribution.
 */
export interface PeerTurnRecord {
  readonly id: string;
  readonly chat: { readonly workspaceId: string; readonly principalId: string; readonly chatId: string };
  /** The chat's stable peer address. */
  readonly address: string;
  readonly plane: PeerTurnPlane;
  /** `gated`: the agent answered with tools disabled. `record-only`: saved for the owner's next turn. */
  readonly mode: 'gated' | 'record-only';
  /** The mailbox row id or the native message uuid. Dedupe key. */
  readonly messageId: string;
  /** Mailbox routing metadata. Absent on native turns and pre-upgrade records. */
  readonly hops?: number;
  readonly automatic?: boolean;
  readonly sender: string;
  readonly text: string;
  readonly status: 'received' | 'answered' | 'interrupted';
  readonly reply?: string;
  readonly ownerRunId?: string;
  readonly at: number;
}

/** Durable store for peer turns. A rejection is logged; the chat keeps running. */
export interface PeerTurnStore {
  record(record: PeerTurnRecord): void | Promise<void>;
  /** Forget a deleted conversation, including receipts from earlier processes. */
  remove?(chat: PeerTurnRecord['chat']): void | Promise<void>;
  /** Restore acknowledged mail after a restart until the owner prompt actually dispatches. */
  pending?(input: { address: string }): PeerInboxMessage[];
  delivered?(input: { address: string; ids: string[] }): void;
}
