import { createRequire } from 'node:module';
import { loadOptionalPeer } from '@jini-ai/core/optional-peer';

export { mailboxTools } from './mailbox-tools.js';

type MailboxStore = typeof import('@jini-ai/daemon/live-chat/node');

export type { PeerMail, MailboxAddressState, MailboxInboxMessage } from '@jini-ai/daemon/live-chat/node';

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
export function loadMailboxStore({ importStore = () => import('@jini-ai/daemon/live-chat/node') } = {}) {
  return withMailboxStore(importStore);
}
