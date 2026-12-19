import type { JiniKernelSecurity } from './compose-jini-kernel.js';
import type { LiveChatsOptions } from '@jini-ai/daemon';

/** Hosts own authentication. Sharing an OS-account mailbox requires a separate trust decision. */
export function lockMailbox({ security, liveChats }: { security: JiniKernelSecurity; liveChats?: LiveChatsOptions | undefined }) {
  if (security.mode === 'host') {
    return security.singlePrincipal === true ? {} : { liveChats: { ...liveChats, mailbox: false } };
  }
  if (security.mode === 'sidecar-strict' || !['127.0.0.1', '::1', 'localhost'].includes(security.host)) {
    return { liveChats: { ...liveChats, allow: false } };
  }
  return {};
}
