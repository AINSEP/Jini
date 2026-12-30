import type { ChatMessage } from '../../core/index.js';
import { isTerminalRunStatus } from '../../core/index.js';

/** Rows this pane sent, retried or reattached, plus what only the pane knows about them right now. */
export interface OwnTurns {
  ids: ReadonlySet<string>;
  /** The reply a run is writing into, if any. */
  activeId: string | null;
  /** Rows a Retry took out; a snapshot read before the host saw that must not bring them back. */
  replacedIds: ReadonlySet<string>;
}

export function mergeSavedMessages({ previous, saved }: { previous: ChatMessage[]; saved: ChatMessage[] }): ChatMessage[] {
  return [...new Map([...previous, ...saved].map(message => [message.id, message])).values()];
}

/** A saved copy that has not caught up with what the pane already shows. */
function isBehind(local: ChatMessage, saved: ChatMessage): boolean {
  if (isTerminalRunStatus({ status: local.runStatus }) && !isTerminalRunStatus({ status: saved.runStatus })) return true;
  if (saved.content === local.content) return (saved.events?.length ?? 0) < (local.events?.length ?? 0);
  return local.content.startsWith(saved.content);
}

function keepsLocal(local: ChatMessage, saved: ChatMessage, own: OwnTurns): boolean {
  // Unsent input and a reply still being written exist only here.
  if (local.inputPending) return true;
  if (local.id === own.activeId && !isTerminalRunStatus({ status: local.runStatus })) return true;
  return own.ids.has(local.id) && isBehind(local, saved);
}

/** Takes the whole saved history without letting an older snapshot overwrite or drop the person's own
 * turns. @complexity O(previous + saved) time and space. */
export function mergeSavedHistory({ previous, saved, own }: { previous: ChatMessage[]; saved: ChatMessage[]; own: OwnTurns }): ChatMessage[] {
  const shown = new Map(previous.map(message => [message.id, message]));
  const accepted = saved.filter(message => {
    const local = shown.get(message.id);
    return local ? !keepsLocal(local, message, own) : !own.replacedIds.has(message.id);
  });
  return accepted.length ? mergeSavedMessages({ previous, saved: accepted }) : previous;
}
