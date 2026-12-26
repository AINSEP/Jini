import { fireEvent, render, screen } from '@testing-library/react';
import { describe, it, expect, beforeEach } from 'vitest';
import { AgentPluginUsage } from '../../components/AgentPluginUsage.js';
import { CHAT_PANE_STYLES } from '../../styles.js';
import { readAgentPluginChatState } from '../../../../../core/agent-plugin-chat-state.js';
import type { ChatMessage } from '../../../../../core/messages.js';
const messages: ChatMessage[] = [{ id: 'm', role: 'assistant', content: '', createdAt: 1,
  events: [{ kind: 'ext', name: 'agent_plugins', data: { conversationId: 'c', state: { decision: null, excluded: [] }, plugins: [{ id: 'theme', name: 'Tovu Theme' }, { id: 'design', name: 'UI/UX Design' }] } }] }];
describe('automatic plugin usage chip', () => {
  beforeEach(() => localStorage.clear());
  it('shows the delivered names and × persists an exclusion without removing other names', () => {
    render(<AgentPluginUsage conversationId="c" messages={messages} />);
    expect(screen.getByText('Using:')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stop using Tovu Theme' }));
    expect(screen.queryByText('Tovu Theme')).not.toBeInTheDocument();
    expect(screen.getByText('UI/UX Design')).toBeInTheDocument();
    expect(readAgentPluginChatState({ conversationId: 'c' }).excluded).toEqual(['theme']);
  });
  it('takes its look from the pane stylesheet, on a solid background', () => {
    render(<AgentPluginUsage conversationId="c" messages={messages} />);
    const bar = screen.getByRole('status');
    expect(bar).toHaveClass('jini-chat-plugin-usage');
    expect(bar.querySelector('[style]')).toBeNull();
    expect(CHAT_PANE_STYLES).toMatch(/\.jini-chat-plugin-usage \{[^}]*background: var\(--jini-chat-panel\);/);
  });
  it('shows a chip that only has an id as words', () => {
    render(<AgentPluginUsage conversationId="c" messages={[{ ...messages[0]!, events: [{ kind: 'ext', name: 'agent_plugins', data: { conversationId: 'c', state: { decision: null, excluded: [] }, plugins: [{ id: 'email-lifecycle', name: 'email-lifecycle' }] } }] }]} />);
    expect(screen.getByRole('button', { name: 'Stop using Email Lifecycle' })).toBeInTheDocument();
  });
  it('shows nothing for an Off event or a different conversation', () => {
    const { rerender } = render(<AgentPluginUsage conversationId="other" messages={messages} />);
    expect(screen.queryByRole('status')).toBeNull();
    rerender(<AgentPluginUsage conversationId="c" messages={[{ ...messages[0]!, events: [{ kind: 'ext', name: 'agent_plugins', data: { conversationId: 'c', plugins: [] } }] }]} />);
    expect(screen.queryByRole('status')).toBeNull();
  });
  it('clears earlier plugin names when the next run has no delivery event', () => {
    const user: ChatMessage = { id: 'next-user', role: 'user', content: 'Next request', createdAt: 2 };
    const assistant: ChatMessage = { id: 'next-assistant', role: 'assistant', content: 'Answer', createdAt: 3,
      events: [{ kind: 'text', text: 'Answer' }] };
    const { rerender } = render(<AgentPluginUsage conversationId="c" messages={messages} />);
    expect(screen.getByText('Using:')).toBeInTheDocument();
    rerender(<AgentPluginUsage conversationId="c" messages={[...messages, user]} />);
    expect(screen.queryByText('Using:')).toBeNull();
    rerender(<AgentPluginUsage conversationId="c" messages={[...messages, user, assistant]} />);
    expect(screen.queryByText('Using:')).toBeNull();
  });
  it('falls back to the usage event\'s own conversation when the host passes none, skipping event-less turns', () => {
    const userTurn: ChatMessage = { id: 'u', role: 'user', content: 'hi', createdAt: 0 };
    render(<AgentPluginUsage messages={[userTurn, ...messages]} />);
    expect(screen.getByRole('status')).toHaveTextContent('Using:Tovu Theme×UI/UX Design×');
  });
});
