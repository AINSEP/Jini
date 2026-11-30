import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ConversationList, defaultConversationListHooks, type ConversationListProps } from '../ConversationList.js';

function setup({ overrides = {} }: { overrides?: Partial<ConversationListProps> }, _optional = {}) {
  const creationActions = { desktop: { onCreate: vi.fn() }, site: { onCreate: vi.fn() } };
  const props: ConversationListProps = {
    hooks: defaultConversationListHooks, conversations: [], activeConversationId: null,
    onSelect: vi.fn(), onCreate: vi.fn(), creationActions, ...overrides,
  };
  const view = render(<ConversationList {...props} />);
  return { ...view, props, creationActions, user: userEvent.setup() };
}

async function open({ user }: { user: ReturnType<typeof userEvent.setup> }) {
  await user.click(screen.getByTestId('conversation-trigger'));
}

describe('host-owned desktop and site creation', () => {
  it('replaces New with translated plus/monitor and plus/globe icon buttons and routes each action', async () => {
    const hooks = { ...defaultConversationListHooks, useT: () => (key: string) => `translated:${key}` };
    const { user, props, creationActions } = setup({ overrides: { hooks } });
    await open({ user });
    expect(screen.queryByTestId('conversation-new')).toBeNull();
    const desktop = screen.getByRole('button', { name: 'translated:New desktop chat' });
    expect(desktop).toHaveAttribute('title', 'translated:New desktop chat');
    expect(desktop).toHaveClass('jini-conv-new');
    expect(desktop.textContent).toBe('');
    expect(desktop.querySelectorAll('svg')).toHaveLength(2);
    expect(desktop.querySelector('[data-conversation-icon="monitor"]')).not.toBeNull();
    await user.click(desktop);
    expect(creationActions.desktop.onCreate.mock.calls).toEqual([[]]);
    expect(creationActions.site.onCreate).not.toHaveBeenCalled();
    expect(screen.queryByTestId('conversation-menu')).toBeNull();
    await open({ user });
    const site = screen.getByRole('button', { name: 'translated:New site chat' });
    expect(site).toHaveAttribute('title', 'translated:New site chat');
    expect(site.querySelector('[data-conversation-icon="globe"]')).not.toBeNull();
    site.focus();
    await user.keyboard('{Enter}');
    expect(creationActions.site.onCreate.mock.calls).toEqual([[]]);
    expect(props.onCreate).not.toHaveBeenCalled();
    expect(screen.queryByTestId('conversation-menu')).toBeNull();
    await open({ user });
    expect(screen.getByTestId('conversation-count')).toHaveTextContent('0');
  });

  it.each(['desktop', 'site'] as const)('disables only the host-disabled %s action', async (kind) => {
    const creationActions = {
      desktop: { onCreate: vi.fn(), disabled: kind === 'desktop' },
      site: { onCreate: vi.fn(), disabled: kind === 'site' },
    };
    const { user } = setup({ overrides: { creationActions } });
    await open({ user });
    const other = kind === 'desktop' ? 'site' : 'desktop';
    const blocked = screen.getByRole('button', { name: `New ${kind} chat` });
    expect(blocked).toBeDisabled();
    await user.click(blocked);
    expect(creationActions[kind].onCreate).not.toHaveBeenCalled();
    expect(screen.getByTestId('conversation-menu')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: `New ${other} chat` })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: `New ${other} chat` }));
    expect(creationActions[other].onCreate).toHaveBeenCalledTimes(1);
  });

  it('applies the existing global creation gate to both actions', async () => {
    const { user, creationActions } = setup({ overrides: { createDisabled: true } });
    await open({ user });
    for (const kind of ['desktop', 'site']) {
      const button = screen.getByRole('button', { name: `New ${kind} chat` });
      expect(button).toBeDisabled();
      await user.click(button);
    }
    expect(creationActions.desktop.onCreate).not.toHaveBeenCalled();
    expect(creationActions.site.onCreate).not.toHaveBeenCalled();
  });

  it.each(['desktop', 'site'] as const)('reports a failed %s creation without falling back to the other store', async (kind) => {
    const failure = new Error('The host refused chat creation');
    const report = { error: vi.fn() };
    const creationActions = {
      desktop: { onCreate: vi.fn(() => { throw failure; }) },
      site: { onCreate: vi.fn(async () => { throw failure; }) },
    };
    const { user, props } = setup({ overrides: { creationActions, report } });
    await open({ user });
    await user.click(screen.getByRole('button', { name: `New ${kind} chat` }));
    await waitFor(() => expect(report.error).toHaveBeenCalledWith(
      { message: `[@jini-ai/chat] ConversationList onCreate:${kind} host effect failed:` }, { error: failure },
    ));
    expect(props.onCreate).not.toHaveBeenCalled();
    expect(creationActions[kind === 'desktop' ? 'site' : 'desktop'].onCreate).not.toHaveBeenCalled();
    expect(screen.queryByTestId('conversation-menu')).toBeNull();
    await open({ user });
    expect(screen.getByTestId('conversation-count')).toHaveTextContent('0');
  });

  it('retains the original New action for hosts without kind-specific actions', async () => {
    const { user, props } = setup({ overrides: { creationActions: undefined } });
    await open({ user });
    expect(screen.queryByRole('button', { name: 'New desktop chat' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'New site chat' })).toBeNull();
    await user.click(screen.getByTestId('conversation-new'));
    expect(props.onCreate).toHaveBeenCalledTimes(1);
  });
});

function KindRows(_required: Record<string, never>) {
  const [conversations, setConversations] = useState<ConversationListProps['conversations']>([
    { id: 'desktop', title: '**General**', kind: 'desktop' },
    { id: 'site', title: 'Site work', kind: 'site' },
    { id: 'legacy', title: 'Older host' },
  ]);
  return <ConversationList hooks={{ ...defaultConversationListHooks, useT: () => (key: string) => `translated:${key}` }}
    conversations={conversations} activeConversationId={null} onSelect={() => {}} onCreate={() => {}}
    onRename={(id, title) => setConversations(rows => rows.map(row => row.id === id ? { ...row, title } : row))}
    onTogglePin={({ id, pinned }) => setConversations(rows => rows.map(row => row.id === id ? { ...row, pinned } : row))} />;
}

describe('conversation ownership icons', () => {
  it('keeps translated monitor/globe row icons through title cleanup, filtering, rename and pin updates', async () => {
    const user = userEvent.setup();
    render(<KindRows />);
    await open({ user });
    const desktop = screen.getByTestId('conversation-item-desktop');
    const icon = within(desktop).getByRole('img', { name: 'translated:Desktop chat' });
    expect(icon).toHaveAttribute('title', 'translated:Desktop chat');
    expect(icon.querySelector('[data-conversation-icon="monitor"]')).not.toBeNull();
    expect(within(desktop).getByText('General')).toBeInTheDocument();
    const site = screen.getByTestId('conversation-item-site');
    expect(within(site).getByRole('img', { name: 'translated:Site chat' }).querySelector('[data-conversation-icon="globe"]')).not.toBeNull();
    expect(within(screen.getByTestId('conversation-item-legacy')).queryByRole('img')).toBeNull();
    await user.click(screen.getByTestId('conversation-pin-desktop'));
    await user.click(screen.getByTestId('conversation-rename-button-desktop'));
    const input = screen.getByTestId('conversation-rename-desktop');
    fireEvent.change(input, { target: { value: 'Renamed desktop' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await user.type(screen.getByTestId('conversation-search'), 'Renamed');
    expect(screen.queryByTestId('conversation-item-site')).toBeNull();
    expect(within(screen.getByTestId('conversation-item-desktop')).getByRole('img', { name: 'translated:Desktop chat' })).toBeInTheDocument();
    expect(screen.getByTestId('conversation-pin-desktop')).toHaveAttribute('title', 'translated:Unpin');
  });

  it('uses ownership supplied by server search results, including unloaded rows', async () => {
    const onSearch = vi.fn(async () => [{ id: 'found', title: '# Remote site', kind: 'site' as const }]);
    const { user } = setup({ overrides: { onSearch } });
    await open({ user });
    await user.type(screen.getByTestId('conversation-search'), 'Remote');
    const row = await screen.findByTestId('conversation-item-found');
    expect(within(row).getByRole('img', { name: 'Site chat' })).toHaveAttribute('title', 'Site chat');
    expect(within(row).getByText('Remote site')).toBeInTheDocument();
  });
});
