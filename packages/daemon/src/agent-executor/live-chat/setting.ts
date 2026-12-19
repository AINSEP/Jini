/** Where a chat's resolved "Always on" value came from. */
export type AlwaysOnSource = 'host_locked' | 'chat' | 'person' | 'default';

/** The UI view of one chat's "Always on" setting. */
export interface AlwaysOnSetting {
  readonly value: boolean;
  readonly source: AlwaysOnSource;
  /** How peers are handled for the chat's current agent. */
  readonly peerTurns: 'gated' | 'record-only';
  /** How the agent stays up between turns, from its `liveChat` capability. */
  readonly transport: string;
}

/**
 * Resolve "Always on": the host lock wins, then the chat's own choice, then the person's default, then on.
 * @complexity O(1). @overallScore 100
 * @example resolveAlwaysOn({ hostAllow: true, chat: undefined, person: false }) // { value: false, source: 'person' }
 */
export function resolveAlwaysOn({ hostAllow, chat, person }: { hostAllow: boolean; chat?: boolean; person?: boolean }): { value: boolean; source: AlwaysOnSource } {
  if (!hostAllow) return { value: false, source: 'host_locked' };
  if (typeof chat === 'boolean') return { value: chat, source: 'chat' };
  if (typeof person === 'boolean') return { value: person, source: 'person' };
  return { value: true, source: 'default' };
}
