import { createRequire } from 'node:module';
import { loadOptionalPeer } from '@jini-ai/core/optional-peer';

export { mailboxTools } from './mailbox-tools.js';

export interface PeerMail {
  id: string;
  sender: string;
  text: string;
  hops: number;
  /** An automatic delivery notice. Replies to it are refused. */
  automatic: boolean;
}

export type MailboxAddressState = 'awake' | 'asleep';

export interface MailboxInboxMessage extends PeerMail {
  recipient: string;
}

// Keep the public declarations usable when a consumer has not installed the optional store.
type MailboxOptions = { directory?: string; now?: () => number };
type Delivery = { id: string; hops: number };
type MailboxDelivery = Delivery & { acknowledged: boolean };

interface MailboxStore {
  openMailbox(input: MailboxOptions & { name: string; transcript?: boolean; unique?: boolean }): {
    name: string;
    call: (input: { tool: string; input: unknown }) =>
      MailboxDelivery | { self: string; peers: string[]; asleep: string[] } | { messages: PeerMail[] };
    send: (input: Record<string, unknown>) => MailboxDelivery;
    close: () => void;
    heartbeat: () => void;
    pending: () => PeerMail[];
    saved: (input: { id: string }) => void;
  };
  createMailboxInbox(options?: MailboxOptions & { heartbeatMs?: number }): {
    hold: (input: { address: string; state: MailboxAddressState }) => void;
    release: (input: { address: string }) => void;
    pendingFor: (input: { addresses: readonly string[]; perRecipient?: number }) => MailboxInboxMessage[];
    ack: (input: { address: string; ids: readonly string[] }) => void;
    send: (input: { from: string; to: string; text: string; replyTo?: string; automatic?: boolean }) => Delivery;
    close: () => void;
    heartbeat: () => void;
  };
  defaultPeerName(input: { client: string; cwd: string }): string;
}

function withMailboxStore<T>(load: () => T): T {
  return loadOptionalPeer({ feature: 'Local peer mailbox', dependency: '@jini-ai/daemon', load }, {
    createError: ({ message, cause }) => Object.assign(new Error(message, { cause }), { code: 'MCP_MAILBOX_DAEMON_UNAVAILABLE' }),
  });
}

/** Load on use so importers can omit the peer and mailbox callers keep synchronous handles. */
function requireMailboxStore(): MailboxStore {
  return withMailboxStore(() => createRequire(import.meta.url)('@jini-ai/daemon/live-chat/node') as MailboxStore);
}

export const openMailbox: MailboxStore['openMailbox'] = options => requireMailboxStore().openMailbox(options);
export const createMailboxInbox: MailboxStore['createMailboxInbox'] = options => requireMailboxStore().createMailboxInbox(options);

/** The daemon owns the mailbox store and is an optional peer, so it loads only when a mailbox command runs. */
export function loadMailboxStore(
  { importStore = () => import('@jini-ai/daemon/live-chat/node') }: { importStore?: () => Promise<MailboxStore> } = {},
): Promise<MailboxStore> {
  return withMailboxStore(importStore);
}
