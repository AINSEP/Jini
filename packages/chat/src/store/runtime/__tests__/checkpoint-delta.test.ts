import { expect, it } from 'vitest';
import type { AgentEvent } from '@jini-ai/core/contracts/site/chat-core';
import { checkpointDelta, checkpointState, mergedCheckpointEvents } from '../checkpoint-delta.js';

const status = { kind: 'status', label: 'Working' } as const;
const text = (value: string): AgentEvent => ({ kind: 'text', text: value });
const use = { kind: 'tool_use', id: 'tool-1', name: 'read', input: { path: 'notes.txt' } } as const;
const result = { kind: 'tool_result', toolUseId: 'tool-1', content: 'read output', isError: false } as const;
const run = { conversationId: 'chat', messageId: 'answer', runId: 'run-1' };
function checkpoint(content: string, events: AgentEvent[]) {
  return checkpointState({ progress: { ...run, content, events }, length: [...JSON.stringify(events)].length, contentLength: [...content].length, version: 'v7' });
}
/** What SQL `substr(events_json, 1, length - n) || suffix` stores, counting characters as SQL does. */
function spliced(stored: string, { removeCharacters, suffix }: { removeCharacters: number; suffix: string }): string {
  const characters = [...stored];
  return characters.slice(0, characters.length - removeCharacters).join('') + suffix;
}

it('builds an exact append suffix from an empty checkpoint and marks a new tool result as progress without text growth', () => {
  expect(checkpointDelta({ previous: checkpoint('', []), progress: { ...run, content: '', events: [status] } }))
    .toEqual({ removeCharacters: 1, suffix: '{"kind":"status","label":"Working"}]', grown: false, events: [status] });
  const previous = checkpoint('', [use]);
  expect(checkpointDelta({ previous, progress: { ...run, content: '', events: [use, result] } })).toEqual({
    removeCharacters: 1, suffix: ',{"kind":"tool_result","toolUseId":"tool-1","content":"read output","isError":false}]', grown: true,
    events: [use, result],
  });
  expect(checkpointDelta({ previous, progress: { ...run, content: '', events: [{ ...use }] } }))
    .toEqual({ removeCharacters: 1, suffix: ']', grown: false, events: [use] });
});

it('replaces only the final growing text using Unicode code points and does not retain half a surrogate in the guard', () => {
  const prefix = 'Draft 🚀';
  const events = [status, text(prefix)];
  const previous = checkpoint(prefix, events);
  expect(checkpointDelta({ previous, progress: { ...run, content: 'Draft 🚀 written', events: [{ ...status }, text('Draft 🚀 written')] } }))
    .toEqual({ removeCharacters: [...'{"kind":"text","text":"Draft 🚀"}]'].length, suffix: '{"kind":"text","text":"Draft 🚀 written"}]', grown: true,
      events: [status, text('Draft 🚀 written')] });
  const boundary = '🚀' + 'x'.repeat(252);
  const receipt = checkpoint(boundary, [text(boundary)]);
  expect(receipt.tail).toBe('x'.repeat(252) + '"}]');
});

it('requires a full checkpoint only for shorter text, which the full checkpoint rejects', () => {
  expect(checkpointDelta({ previous: checkpoint('Draft', [status, text('Draft')]), progress: { ...run, content: 'D', events: [status, text('Draft')] } })).toBeUndefined();
});

// #119: these all fell back to the full checkpoint, which loaded and parsed the saved row. The
// receipt proves the stored array, so the delta now stores the same merge from memory.
it.each([
  { reason: 'a shorter event history', content: 'Draft', events: [status], stored: [status], grown: false },
  { reason: 'duplicate tool calls', content: 'Draft', events: [status, text('Draft'), use, { ...use }], stored: [status, text('Draft'), use], grown: true },
  { reason: 'a rewritten prefix', content: 'Draft plus', events: [{ ...status, label: 'Reordered' }, text('Draft plus')],
    stored: [{ ...status, label: 'Reordered' }, text('Draft plus')], grown: true },
  { reason: 'a replaced event kind', content: 'Draft', events: [status, use], stored: [status, use], grown: true },
  { reason: 'a rewritten last text', content: 'Other', events: [status, text('Other')], stored: [status, text('Other')], grown: false },
  { reason: 'an empty replay', content: 'Draft', events: [], stored: [], grown: false },
])('splices $reason into exactly the merged events', ({ content, events, stored, grown }) => {
  const saved = [status, text('Draft')];
  const delta = checkpointDelta({ previous: checkpoint('Draft', saved), progress: { ...run, content, events } })!;
  expect(delta.events).toEqual(stored);
  expect(delta.grown).toBe(grown);
  expect(spliced(JSON.stringify(saved), delta)).toBe(JSON.stringify(stored));
});

it('keeps a saved-only tool barrier after the replay, as the full checkpoint merge does', () => {
  const saved = [status, text('Draft'), use];
  const incoming = [status, text('Draft more')];
  const delta = checkpointDelta({ previous: checkpoint('Draft', saved), progress: { ...run, content: 'Draft more', events: incoming } })!;
  expect(delta.events).toEqual([status, text('Draft more'), use]);
  expect(delta.events).toEqual(mergedCheckpointEvents({ saved, incoming }));
  expect(delta).toMatchObject({ grown: true, removeCharacters: [...`${JSON.stringify(text('Draft'))},${JSON.stringify(use)}]`].length });
  expect(spliced(JSON.stringify(saved), delta)).toBe(JSON.stringify(delta.events));
});
