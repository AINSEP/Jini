import type { AgentExecutorRunInput } from '../contracts.js';
import type { LiveChatRunInput } from './identity.js';

/** The run's live-chat identity: `liveChat`, or the deprecated `warmChat` with `siteName` as the label. */
export function liveChatOf(input: Pick<AgentExecutorRunInput, 'liveChat' | 'warmChat'>): LiveChatRunInput | undefined {
  // An explicit identity (including the legacy alias) takes precedence. Hosted executors must
  // supply their own principal, even when the run has a session id.
  // Without a stable id, sharing a process could mix unrelated runs in the same directory.
  if (input.liveChat !== undefined) return input.liveChat || undefined;
  if (!input.warmChat) return undefined;
  const { siteName, ...chat } = input.warmChat;
  return { ...chat, label: siteName };
}
