import type { AgentEvent, ChatMessage } from '../../core/index.js';

/** Normalize both inputs to prefix-based replay when a checkpoint retained only the tail. */
export function screenReplayEvents({ content, events = [] }: ChatMessage): AgentEvent[] {
  if (!content.includes('```screen')) return events;
  const tail = events.filter(event => event.kind === 'text').map(event => event.text).join('');
  if (!content.endsWith(tail) || content === tail) return events;
  const prefix = content.slice(0, content.length - tail.length);
  return [{ kind: 'text', text: prefix }, ...events];
}
