import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { renderWithChatSurfaces } from '../../../../__tests__/fake-chat-surfaces.js';
import { createFakeChatTransport } from '../../../../hooks/testing/fake-transport.js';
import { AgentRuntimePicker } from '../../components/AgentRuntimePicker.js';
import { ChatPane } from '../../components/ChatPane.js';

const claude = { id: 'claude', name: 'Claude', available: true };
const codex = { id: 'codex', name: 'Codex', available: true };

it('shows no empty state while the list is still loading', async () => {
  const user = userEvent.setup();
  renderWithChatSurfaces(<AgentRuntimePicker agents={[]} scanning value={{ agentId: '' }} onChange={vi.fn()} />);
  const trigger = screen.getByRole('button', { name: 'Choose agent' });
  expect(trigger).toHaveAttribute('aria-busy', 'true');
  expect(trigger.querySelector('.jini-runtime-loading')).not.toBeNull();
  await user.click(trigger);
  expect(screen.queryByText('No available code agents')).not.toBeInTheDocument();
  expect(screen.getByText('Scanning PATH…')).toBeInTheDocument();
});

it('keeps the selected agent until a partial list settles', () => {
  const onSelectionChange = vi.fn();
  const transport = createFakeChatTransport();
  const pane = (agents: readonly (typeof claude)[], scanningAgents: boolean) => (
    <ChatPane transport={transport} agents={agents} scanningAgents={scanningAgents}
      selection={{ agentId: 'codex' }} onSelectionChange={onSelectionChange} />
  );
  const view = renderWithChatSurfaces(pane([claude], true));
  expect(onSelectionChange).not.toHaveBeenCalled();
  view.rerender(pane([claude, codex], false));
  expect(onSelectionChange).not.toHaveBeenCalledWith(expect.objectContaining({ agentId: 'claude' }));
});
