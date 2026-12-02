import { expect, it } from 'vitest';
import { conversationListView, selectionRunContext } from '../rules.js';
import type { ChatPaneAgentSelection } from '../../chat-pane/types.js';

it.each<{ selection: ChatPaneAgentSelection; expected: Record<string, string> }>([
  { selection: { agentId: 'codex' }, expected: {} },
  { selection: { agentId: 'codex', model: 'model-a' }, expected: { model: 'model-a' } },
  { selection: { agentId: 'codex', reasoning: 'high' }, expected: { reasoning: 'high' } },
  { selection: { agentId: 'codex', model: 'model-a', reasoning: 'high' }, expected: { model: 'model-a', reasoning: 'high' } },
])('projects only explicitly selected model and reasoning into run context: $selection', ({ selection, expected }) => {
  const before = { ...selection };
  expect(selectionRunContext({ selection, prompt: 'Inspect this', workingDirectory: '/project' })).toStrictEqual(expected);
  expect(selection).toEqual(before);
});

it('omits the conversation id for a new chat and copies the host list', () => {
  const conversations = Object.freeze([
    { id: 'a', title: 'First' }, { id: 'b', title: 'Second' },
  ]);
  const view = conversationListView({ conversations, activeId: null });
  expect(view).toStrictEqual({ listItems: [{ id: 'a', title: 'First' }, { id: 'b', title: 'Second' }], conversationIdProp: {} });
  expect(view.listItems).not.toBe(conversations);
  view.listItems.pop();
  expect(conversations).toEqual([{ id: 'a', title: 'First' }, { id: 'b', title: 'Second' }]);
});

it('preserves an explicit conversation id, including an empty host key', () => {
  expect(conversationListView({ conversations: [], activeId: 'chat-b' }).conversationIdProp).toEqual({ conversationId: 'chat-b' });
  expect(conversationListView({ conversations: [], activeId: '' }).conversationIdProp).toEqual({ conversationId: '' });
});
