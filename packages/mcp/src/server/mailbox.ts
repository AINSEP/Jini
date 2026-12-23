import { loadOptionalPeer } from '@jini-ai/core/optional-peer';

export { mailboxTools } from './mailbox-tools.js';

/** The daemon owns the mailbox store and is an optional peer, so it loads only when a mailbox command runs. */
export function loadMailboxStore({ importStore = () => import('@jini-ai/daemon/live-chat/node') } = {}) {
  return loadOptionalPeer({ feature: 'Local peer mailbox', dependency: '@jini-ai/daemon', load: importStore }, {
    createError: ({ message, cause }) => Object.assign(new Error(message, { cause }), { code: 'MCP_MAILBOX_DAEMON_UNAVAILABLE' }),
  });
}
