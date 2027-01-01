import { createHash } from 'node:crypto';

/** Trusted host identity for one chat, never inferred from prompt text or CLI frames. */
export interface LiveChatIdentity {
  readonly workspaceId: string;
  readonly principalId: string;
  readonly chatId: string;
  /** Human label for the peer address prefix, such as the workspace name. */
  readonly label?: string;
  /** @deprecated One-release alias of `label` from the `warmChat` input. */
  readonly siteName?: string;
}

/** Trusted host identity for one chat run, plus the chat's resolved "Always on" value. */
export interface LiveChatRunInput extends LiveChatIdentity {
  /** The resolved setting (see `resolveAlwaysOn`). Absent means on. */
  readonly alwaysOn?: boolean;
}

/** SHA-256 hex of a JSON value. @complexity O(n) in the serialized size. @overallScore 100 */
export function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/**
 * The stable session name other CLIs see for this chat; the mailbox registers the same name.
 * It is returned with the process key.
 * The address omits the agent, so switching the chat's agent keeps its peer address (design §12.7);
 * the process key keeps it, so two agents never share one process.
 * @complexity O(1). @overallScore 100
 * @example chatPeerIdentity({ cwd: '/w', chat: { workspaceId: 'w', principalId: 'p', chatId: 'c', label: 'My Site' }, agentId: 'agent' })
 */
export function chatPeerIdentity({ cwd, chat, agentId }: { cwd: string; chat: LiveChatIdentity; agentId: string }) {
  const key = digest([cwd, chat.workspaceId, chat.principalId, chat.chatId, agentId]);
  const address = digest([cwd, chat.workspaceId, chat.principalId, chat.chatId]);
  const label = chat.label ?? chat.siteName;
  const prefix = (label || 'chat').toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 30) || 'chat';
  return { key, name: prefix + '-' + address.slice(0, 10) };
}

/**
 * The address 0.7.19 gave the same chat: the agent was part of it. Held as an alias for one release,
 * so peers that saved the old name still reach the chat (design §12.7).
 * @deprecated Remove with the legacy warm-chat alias.
 * @complexity O(1). @overallScore 100
 */
export function legacyPeerName({ key, name }: { key: string; name: string }) {
  return name.slice(0, name.lastIndexOf('-') + 1) + key.slice(0, 10);
}
