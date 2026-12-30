import path from 'node:path';
import { readFileSync } from 'node:fs';
import { act, render, renderHook, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ChatSettingsDialog } from '../components/ChatSettingsDialog.js';
import { useChatSettingsDialog, useChatSettingsView } from '../components/ChatSettingsDialog.hooks.js';
import { HISTORY_COMPACTION_INFO } from '../../core/history-compaction.js';

describe('advanced chat settings', () => {
  it.each([
    ['.jini-chat-settings-header .jini-dialog-title', 'font-weight: var(--jini-font-weight-bold, 700);'],
    ['.jini-chat-settings-legend', 'font-weight: var(--jini-font-weight-semibold, 600);'],
    ['.jini-chat-settings-dialog', 'border-radius: var(--jini-chat-radius-lg, 12px);'],
    ['.jini-chat-settings-dialog .jini-chat-settings-close', 'border-radius: var(--jini-chat-radius, 8px);'],
    ['.jini-chat-settings-row--master', 'border-radius: var(--jini-chat-radius-lg, 12px) var(--jini-chat-radius-lg, 12px) 0 0;'],
    ['.jini-chat-settings-capabilities', 'border-radius: 0 0 var(--jini-chat-radius-lg, 12px) var(--jini-chat-radius-lg, 12px);'],
    ['.jini-chat-settings-dialog > .jini-ui-tab-bar .jini-ui-tab-bar-item', 'font-size: var(--jini-font-size-sm, 0.875rem);'],
    ['.jini-chat-settings-legend', 'font-size: var(--jini-font-size-sm, 0.875rem);'],
    ['.jini-chat-settings-segment', 'font-size: var(--jini-font-size-sm, 0.875rem);'],
    ['.jini-chat-settings-note', 'font-size: var(--jini-font-size-sm, 0.875rem);'],
    ['.jini-chat-settings-error', 'font-size: var(--jini-font-size-sm, 0.875rem);'],
  ])('themes %s through shared tokens with standalone defaults', (selector, declaration) => {
    const css = readFileSync(path.resolve(__dirname, '../styles/chat-settings.css'), 'utf8');
    const rule = css.split(`${selector} {`)[1]!.split('}')[0];
    expect(rule).toContain(declaration);
  });

  it('keeps open state in the hook', () => {
    const { result } = renderHook(() => useChatSettingsDialog({}));
    expect(result.current.open).toBe(false);
    act(() => result.current.show({}));
    expect(result.current.open).toBe(true);
    act(() => result.current.close({}));
    expect(result.current.open).toBe(false);
  });
  it('calls the supplied display and permission owners without its own settings copy', async () => {
    const user = userEvent.setup(), select = vi.fn(), change = vi.fn();
    render(<ChatSettingsDialog open onClose={vi.fn()} displaySections={[
      { key: 'tools', label: 'Tool calls', items: [{ key: 'show', label: 'Show', role: 'menuitemradio', checked: true, onSelect: select }] },
      { key: 'transcript', items: [{ key: 'done', label: 'Done line', role: 'menuitemcheckbox', checked: true, onSelect: select }] },
    ]} permissions={{ enabled: true, canEdit: true, capabilities: [{ key: 'shell', label: 'Bash/shell', description: 'Run shell commands.', enabled: true }], onChange: change }} />);
    const dialog = screen.getByRole('dialog', { name: 'Chat settings' });
    await user.click(within(dialog).getByRole('switch', { name: 'Done line' }));
    expect(select).toHaveBeenCalledOnce();
    await user.click(within(dialog).getByRole('tab', { name: 'Agent permissions' }));
    await user.click(within(dialog).getByRole('switch', { name: 'Bash/shell' }));
    expect(change).toHaveBeenCalledWith({ key: 'shell', enabled: false });
    expect(within(dialog).getByText('Permission changes apply to the next run.')).toBeTruthy();
  });
  it('draws a menuitem as a button and publishes the handles the host supplies', async () => {
    const user = userEvent.setup(), open = vi.fn(), blocked = vi.fn();
    render(<ChatSettingsDialog open onClose={vi.fn()} agentHandle="chat-settings" displaySections={[{ key: 'keys', items: [
      { key: 'keys', label: 'API keys', role: 'menuitem', hasPopup: 'dialog', handle: 'chat-api-keys', onSelect: open },
      { key: 'locked', label: 'Locked', role: 'menuitem', disabled: true, onSelect: blocked },
    ] }]} permissions={{ enabled: true, canEdit: true, capabilities: [], onChange: vi.fn() }} />);
    const button = screen.getByRole('button', { name: 'API keys' });
    expect(button).toHaveAttribute('data-agent-element', 'chat-api-keys');
    expect(button).toHaveAttribute('aria-haspopup', 'dialog');
    button.focus();
    await user.keyboard('{Enter}');
    expect(open).toHaveBeenCalledOnce();
    await user.click(screen.getByRole('button', { name: 'Locked' }));
    expect(blocked).not.toHaveBeenCalled();
    expect(screen.getByRole('tab', { name: 'Agent permissions' })).toHaveAttribute('data-agent-element', 'chat-settings-tab-permissions');
  });

  it('renders host tabs backed by settings, including the default and an explicit false override', async () => {
    const user = userEvent.setup(), onChange = vi.fn();
    const settings = { open: true, onClose: vi.fn(), displaySections: [],
      permissions: { enabled: true, canEdit: true, capabilities: [], onChange: vi.fn() } };
    const row = { key: 'summaries', label: 'Show summaries', help: 'Adds a summary after replies.',
      defaultValue: true, onChange };
    const tab = { id: 'summaries', label: 'Summaries', switches: [row] };
    const { rerender } = render(<ChatSettingsDialog {...settings} hostTabs={[tab]} />);
    await user.click(screen.getByRole('tab', { name: 'Summaries' }));
    const control = screen.getByRole('switch', { name: 'Show summaries' });
    expect(control).toBeChecked();
    expect(control).toHaveAccessibleDescription(row.help);
    await user.click(control);
    expect(onChange).toHaveBeenCalledWith({ value: false });

    rerender(<ChatSettingsDialog {...settings} hostTabs={[{ ...tab, switches: [{ ...row, value: false }] }]} />);
    expect(control).not.toBeChecked();
    rerender(<ChatSettingsDialog {...settings} hostTabs={[]} />);
    expect(screen.getByRole('tabpanel', { name: 'Display' })).toBeVisible();
  });

  it('hides Approval cards when the host connects no store, including while the tab is open', async () => {
    const base = { open: true, onClose: vi.fn(), displaySections: [],
      permissions: { enabled: true, canEdit: true, capabilities: [], onChange: vi.fn() } };
    const { rerender } = render(<ChatSettingsDialog {...base} />);
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Display', 'Agent permissions']);
    rerender(<ChatSettingsDialog {...base} approvalCards={{ values: {}, onChange: vi.fn() }} />);
    await userEvent.setup().click(screen.getByRole('tab', { name: 'Approval cards' }));
    rerender(<ChatSettingsDialog {...base} />);
    expect(screen.queryByRole('tab', { name: 'Approval cards' })).toBeNull();
    expect(screen.queryByRole('switch', { name: 'Delete' })).toBeNull();
    expect(screen.getByRole('tabpanel', { name: 'Display' })).toBeVisible();
  });

  it('shows Approval cards defaults and sends one user-scoped change per switch', async () => {
    const user = userEvent.setup(), onChange = vi.fn();
    const base = { open: true, onClose: vi.fn(), displaySections: [],
      permissions: { enabled: true, canEdit: true, capabilities: [], onChange: vi.fn() } };
    const { rerender } = render(<ChatSettingsDialog {...base} approvalCards={{ values: {}, onChange }} />);
    await user.click(screen.getByRole('tab', { name: 'Approval cards' }));
    const rows = [
      ['deletion', 'Delete', true],
      ['spending', 'Pay, buy or move money', true],
      ['outbound', 'Send or post to other people', true],
      ['access', 'Change who has access', true],
      ['toolChanges', 'Other plugin and connected-tool changes', false],
      ['browserActions', 'Other browser actions', false],
    ] as const;
    for (const [, label, defaultValue] of rows) {
      const control = screen.getByRole('switch', { name: label, checked: defaultValue });
      expect(control).toBeEnabled();
    }
    for (const [key, label, defaultValue] of rows) {
      await user.click(screen.getByRole('switch', { name: label, checked: defaultValue }));
      expect(onChange).toHaveBeenLastCalledWith({ key, value: !defaultValue });
      rerender(<ChatSettingsDialog {...base} approvalCards={{ values: { [key]: !defaultValue }, onChange }} />);
      expect(screen.getByRole('switch', { name: label, checked: !defaultValue })).toBeEnabled();
    }
    expect(onChange).toHaveBeenCalledTimes(rows.length);
  });

  it('shows personal CLI settings and sends changes to the app settings owner', async () => {
    const user = userEvent.setup(), onChange = vi.fn();
    render(<ChatSettingsDialog open onClose={vi.fn()} displaySections={[]} permissions={{
      enabled: true, canEdit: true, capabilities: [], onChange: vi.fn(),
      personalCliTools: { enabled: true, onChange },
    }} />);
    await user.click(screen.getByRole('tab', { name: 'Agent permissions' }));
    const toggle = screen.getByRole('switch', { name: 'Use personal settings' });
    expect(toggle).toBeChecked();
    expect(toggle).toHaveAccessibleDescription(/Claude\/Codex tools, settings and memory.*outside the app’s approval cards/);
    await user.click(toggle);
    expect(onChange).toHaveBeenCalledWith({ enabled: false });
  });

  it('reads and writes the local daemon preference when no host port is supplied', async () => {
    const user = userEvent.setup();
    const fetchSetting = vi.fn()
      .mockResolvedValueOnce(Response.json({ enabled: true }))
      .mockResolvedValueOnce(Response.json({ enabled: false }));
    render(<ChatSettingsDialog open onClose={vi.fn()} displaySections={[]} personalCliToolsFetch={fetchSetting} permissions={{
      enabled: true, canEdit: true, capabilities: [], onChange: vi.fn(),
    }} />);
    await user.click(screen.getByRole('tab', { name: 'Agent permissions' }));
    const toggle = await screen.findByRole('switch', { name: 'Use personal settings' });
    expect(toggle).toBeChecked();
    await user.click(toggle);
    expect(fetchSetting).toHaveBeenLastCalledWith('/api/settings/personal-cli-tools',
      expect.objectContaining({ method: 'PUT', body: '{"enabled":false}' }));
    expect(toggle).not.toBeChecked();
  });

  it('shows hosted permissions disabled', async () => {
    render(<ChatSettingsDialog open onClose={vi.fn()} displaySections={[]} permissions={{
      enabled: false, canEdit: false, unavailableReason: 'Not available on hosted sites',
      capabilities: [{ key: 'shell', label: 'Bash/shell', description: 'Run shell commands.', enabled: false }], onChange: vi.fn(),
    }} />);
    await userEvent.setup().click(screen.getByRole('tab', { name: 'Agent permissions' }));
    for (const toggle of screen.getAllByRole('switch')) expect(toggle.hasAttribute('disabled')).toBe(true);
    expect(screen.getByText('Not available on hosted sites')).toBeTruthy();
  });
  it('splits display and permissions into keyboard tabs with only the active panel shown', async () => {
    const user = userEvent.setup();
    render(<ChatSettingsDialog open onClose={vi.fn()} displaySections={[
      { key: 'transcript', items: [{ key: 'done', label: 'Done line', role: 'menuitemcheckbox', checked: true, onSelect: vi.fn() }] },
    ]} permissions={{ enabled: true, canEdit: true, capabilities: [{ key: 'shell', label: 'Bash/shell', description: 'Run shell commands.', enabled: true }], onChange: vi.fn() }} />);
    const display = screen.getByRole('tab', { name: 'Display' });
    expect(display.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tabpanel', { name: 'Display' })).toBeTruthy();
    expect(screen.queryByRole('switch', { name: 'Bash/shell' })).toBeNull();
    display.focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Agent permissions' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tabpanel', { name: 'Agent permissions' })).toBeTruthy();
    expect(screen.queryByRole('switch', { name: 'Done line' })).toBeNull();
    expect(screen.getByRole('switch', { name: 'Full CLI access' })).toBeTruthy();
  });
  it('explains each option in a visible one-line description the control is described by, with no info icons', async () => {
    const user = userEvent.setup();
    render(<ChatSettingsDialog open onClose={vi.fn()} displaySections={[
      { key: 'tools', label: 'Tool calls', description: 'How tool calls appear.', items: [{ key: 'show', label: 'Show', role: 'menuitemradio', checked: true, hint: 'Every tool call.', onSelect: vi.fn() }] },
      { key: 'transcript', items: [{ key: 'done', label: 'Done line', role: 'menuitemcheckbox', checked: true, hint: 'Time and cost.', onSelect: vi.fn() }] },
    ]} permissions={{ enabled: false, canEdit: true, capabilities: [{ key: 'shell', label: 'Bash/shell', description: 'Run shell commands.', enabled: false }], onChange: vi.fn() }} />);
    const described = (element: HTMLElement) => document.getElementById(element.getAttribute('aria-describedby') ?? '');
    expect(screen.queryByRole('button', { name: /More info/ })).toBeNull();
    expect(described(screen.getByRole('group', { name: 'Tool calls' }))?.textContent).toBe('How tool calls appear.');
    expect(screen.queryByText('Every tool call.')).toBeNull();
    const doneLine = described(screen.getByRole('switch', { name: 'Done line' }));
    expect(doneLine?.textContent).toBe('Time and cost.');
    expect(doneLine?.className).toContain('jini-chat-settings-description');
    await user.click(screen.getByRole('tab', { name: 'Agent permissions' }));
    expect(described(screen.getByRole('switch', { name: 'Bash/shell' }))?.textContent).toBe('Run shell commands.');
    expect(described(screen.getByRole('switch', { name: 'Full CLI access' }))?.textContent).toBe('Turn every capability below on or off at once.');
    expect(screen.queryByRole('button', { name: /More info/ })).toBeNull();
  });
  it('gives a radio group one help tip beside its legend and a switch its own, neither selecting anything', async () => {
    const user = userEvent.setup(), onSelect = vi.fn();
    render(<ChatSettingsDialog open onClose={vi.fn()} displaySections={[
      { key: 'tools', label: 'Tool calls', tooltip: '• Show: Every call.\n• Hidden: Failed calls only.', items: [
        { key: 'show', label: 'Show', role: 'menuitemradio', checked: false, onSelect },
        { key: 'hidden', label: 'Hidden', role: 'menuitemradio', checked: true, onSelect },
      ] },
      { key: 'transcript', items: [{ key: 'done', label: 'Done line', role: 'menuitemcheckbox', checked: true, tooltip: 'Switch help.', onSelect }] },
    ]} permissions={{ enabled: false, canEdit: true, capabilities: [], onChange: vi.fn() }} />);
    const group = screen.getByRole('group', { name: 'Tool calls' });
    const radioHelp = within(group).getByRole('button', { name: /^• Show: Every call\.\s+• Hidden: Failed calls only\.$/ });
    // One ⓘ for the group, none per option, and the group's name stays its legend text.
    expect(group.querySelectorAll('.jini-ui-info-tip-icon')).toHaveLength(1);
    expect(radioHelp.closest('legend')).not.toBeNull();
    // The dialog bounds its own tips, so a host dock's narrower bounds never pull them off their icon.
    expect(radioHelp.closest('[data-jini-tip-bounds]')?.tagName).toBe('DIALOG');
    expect(radioHelp.closest('label')).toBeNull();
    expect(group).toHaveAccessibleDescription(/^• Show: Every call\.\s+• Hidden: Failed calls only\.$/);
    expect(screen.getByRole('radio', { name: 'Show' })).not.toHaveAttribute('aria-describedby');
    await user.click(radioHelp);
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByRole('radio', { name: 'Hidden' })).toBeChecked();
    const switchHelp = screen.getByRole('button', { name: 'Switch help.' });
    expect(switchHelp).toBeInTheDocument();
    expect(switchHelp.closest('label')).toBeNull();
    expect(screen.getByRole('switch', { name: 'Done line' })).toHaveAccessibleDescription('Switch help.');
    await user.click(switchHelp);
    expect(onSelect).not.toHaveBeenCalled();
  });
  it('closes from the header close button', async () => {
    const onClose = vi.fn();
    render(<ChatSettingsDialog open onClose={onClose} displaySections={[]} permissions={{ enabled: false, canEdit: true, capabilities: [], onChange: vi.fn() }} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});


it('renders panel copy from the injected settings view', () => {
  const useChatSettingsViewHook: typeof useChatSettingsView = (required) => {
    const vm = useChatSettingsView(required);
    return { ...vm, t: (key) => `injected:${key}` };
  };
  render(<ChatSettingsDialog open onClose={vi.fn()} displaySections={[]}
    permissions={{ enabled: false, canEdit: true, capabilities: [], onChange: vi.fn() }}
    useChatSettingsViewHook={useChatSettingsViewHook} />);
  expect(screen.getByRole('dialog', { name: 'injected:Chat settings' })).toBeInTheDocument();
  expect(screen.getByRole('tabpanel', { name: 'injected:Display' })).toBeInTheDocument();
});

describe('host extras in the Display tab', () => {
  it('offers Stop AI chat on exit, off until the host says otherwise', async () => {
    const change = vi.fn(), permissions = { enabled: true, canEdit: true, capabilities: [], onChange: vi.fn() };
    render(<ChatSettingsDialog open onClose={vi.fn()} displaySections={[]} permissions={permissions}
      stopOnExit={{ onChange: change }} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: 'Agent behavior' }));
    const toggle = screen.getByRole('switch', { name: 'Stop the AI when I close the chat' });
    expect(toggle).not.toBeChecked();
    expect(toggle).toHaveAccessibleDescription('Stops the current reply when you close the chat assistant.');
    await user.click(toggle);
    expect(change).toHaveBeenCalledWith({ on: true });
  });
  it('publishes an assistant control for each behavior setting when the host supplies a base handle', async () => {
    const onChange = vi.fn();
    const port = { on: false, onChange };
    render(<ChatSettingsDialog open onClose={vi.fn()} agentHandle="chat-settings" displaySections={[]}
      permissions={{ enabled: true, canEdit: true, capabilities: [], onChange }}
      alwaysOn={port} multipleAgents={port} stopOnExit={port} historyCompaction={port} />);
    await userEvent.setup().click(screen.getByRole('tab', { name: 'Agent behavior' }));
    for (const [name, action] of [
      ['Always on', 'always-on'],
      ['Use multiple agents', 'multiple-agents'],
      ['Stop the AI when I close the chat', 'stop-on-close'],
      ['Compact chat history', 'compact-history'],
    ] as const) {
      const toggle = screen.getByRole('switch', { name });
      expect(toggle).toHaveAttribute('data-agent-element', `chat-settings-behavior-${action}`);
      expect(toggle).toHaveAttribute('data-agent-role', 'checkbox');
    }
  });
  it('offers Use multiple agents with its explanation in an info tip', async () => {
    const change = vi.fn(), permissions = { enabled: true, canEdit: true, capabilities: [], onChange: vi.fn() };
    render(<ChatSettingsDialog open onClose={vi.fn()} displaySections={[]} permissions={permissions}
      multipleAgents={{ on: false, error: 'The setting could not be saved. (SAVE_FAILED)', onChange: change }} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: 'Agent behavior' }));
    const toggle = screen.getByRole('switch', { name: 'Use multiple agents' });
    expect(toggle).not.toBeChecked();
    expect(toggle).toHaveAccessibleDescription('When this is on, the main agent can use subagents for work.');
    expect(screen.getByRole('alert').textContent).toBe('The setting could not be saved. (SAVE_FAILED)');
    await user.click(toggle);
    expect(change).toHaveBeenCalledWith({ on: true });
  });
  it('moves the saved subagents permission into a single Agent behavior switch', async () => {
    const onChange = vi.fn();
    const capabilities = [
      { key: 'subagents', label: 'Use subagents', description: 'Split work up.', enabled: false },
    ];
    const dialog = (canEdit: boolean) => <ChatSettingsDialog open onClose={vi.fn()} displaySections={[]}
      permissions={{ enabled: true, canEdit, capabilities, onChange }} />;
    const { rerender } = render(dialog(true));
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: 'Agent permissions' }));
    expect(screen.queryByRole('switch', { name: 'Use subagents' })).toBeNull();
    await user.click(screen.getByRole('switch', { name: 'Full CLI access' }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ enabled: false });

    await user.click(screen.getByRole('tab', { name: 'Agent behavior' }));
    const tab = screen.getByRole('tabpanel', { name: 'Agent behavior' });
    const toggle = within(tab).getByRole('switch', { name: 'Use multiple agents' });
    expect(within(tab).getAllByRole('switch')).toEqual([toggle]);
    expect(toggle).not.toBeChecked();
    expect(toggle).toHaveAccessibleDescription(/When this is on, the main agent can use subagents for work\./);
    await user.click(toggle);
    expect(onChange).toHaveBeenLastCalledWith({ key: 'subagents', enabled: true });

    rerender(dialog(false));
    expect(within(tab).getByRole('switch', { name: 'Use multiple agents' })).toBeDisabled();
  });
  it.each([
    ['a passed multipleAgents port', true, false],
    ['the opt-out', false, true],
  ] as const)('leaves the host its own subagents row with %s', async (_name, withPort, keepSubagentsRow) => {
    const onChange = vi.fn(), onPortChange = vi.fn();
    render(<ChatSettingsDialog open onClose={vi.fn()} displaySections={[]} keepSubagentsRow={keepSubagentsRow}
      permissions={{ enabled: true, canEdit: true, onChange,
        capabilities: [{ key: 'subagents', label: 'Use subagents', description: 'Split work up.', enabled: false }] }}
      {...(withPort ? { multipleAgents: { on: true, onChange: onPortChange } } : {})} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: 'Agent permissions' }));
    await user.click(screen.getByRole('switch', { name: 'Use subagents' }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ key: 'subagents', enabled: true });
    if (!withPort) return expect(screen.queryByRole('tab', { name: 'Agent behavior' })).toBeNull();
    await user.click(screen.getByRole('tab', { name: 'Agent behavior' }));
    const toggle = screen.getByRole('switch', { name: 'Use multiple agents' });
    expect(toggle).toBeChecked();
    await user.click(toggle);
    expect(onPortChange).toHaveBeenCalledExactlyOnceWith({ on: false });
  });
  it('shows a capability row in the tab it names, with the permission error beside it', async () => {
    const change = vi.fn();
    render(<ChatSettingsDialog open onClose={vi.fn()} agentHandle="chat-settings" displaySections={[]} permissions={{ enabled: true, canEdit: true,
      error: 'The setting could not be saved. (SAVE_FAILED)', onChange: change, capabilities: [
        { key: 'shell', label: 'Bash/shell', description: 'Run shell commands.', enabled: true },
        { key: 'subagents', label: 'Use subagents', description: 'Split work up.', enabled: false, tab: 'behavior' },
      ] }} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: 'Agent permissions' }));
    expect(screen.queryByRole('switch', { name: 'Use subagents' })).toBeNull();
    await user.click(screen.getByRole('tab', { name: 'Agent behavior' }));
    expect(screen.queryByRole('switch', { name: 'Bash/shell' })).toBeNull();
    expect(screen.getByRole('alert').textContent).toBe('The setting could not be saved. (SAVE_FAILED)');
    const subagents = screen.getByRole('switch', { name: 'Use multiple agents' });
    expect(subagents).toHaveAttribute('data-agent-element', 'chat-settings-behavior-capability-subagents');
    await user.click(subagents);
    expect(change).toHaveBeenCalledWith({ key: 'subagents', enabled: true });
    await user.click(screen.getByRole('tab', { name: 'Agent permissions' }));
    await user.click(screen.getByRole('switch', { name: 'Full CLI access' }));
    expect(change).toHaveBeenCalledWith({ enabled: false });
  });
  it('mounts the host extra after the display groups and keeps it out of the permissions tab', async () => {
    render(<ChatSettingsDialog open onClose={vi.fn()} displaySections={[
      { key: 'transcript', items: [{ key: 'done', label: 'Done line', role: 'menuitemcheckbox', checked: true, onSelect: vi.fn() }] },
    ]} permissions={{ enabled: true, canEdit: true, capabilities: [], onChange: vi.fn() }}
      displayExtra={<button type="button">Clean up chats</button>} />);
    const panel = screen.getByRole('tabpanel');
    const extra = within(panel).getByRole('button', { name: 'Clean up chats' });
    expect(panel.lastElementChild?.contains(extra)).toBe(true);
    await userEvent.setup().click(screen.getByRole('tab', { name: 'Agent permissions' }));
    expect(screen.queryByRole('button', { name: 'Clean up chats' })).toBeNull();
  });
  it('offers Always on under Agent behavior and says a peer can read the chat', async () => {
    const change = vi.fn(), permissions = { enabled: true, canEdit: true, capabilities: [], onChange: vi.fn() };
    const { rerender } = render(<ChatSettingsDialog open onClose={vi.fn()} displaySections={[]} permissions={permissions}
      alwaysOn={{ on: true, onChange: change }} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: 'Agent behavior' }));
    const toggle = screen.getByRole('switch', { name: 'Always on' }) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    expect(toggle.getAttribute('aria-describedby') && document.getElementById(toggle.getAttribute('aria-describedby')!)?.textContent)
      .toContain('A peer can read whatever this chat sends it.');
    await user.click(toggle);
    expect(change).toHaveBeenCalledWith({ on: false });
    rerender(<ChatSettingsDialog open onClose={vi.fn()} displaySections={[]} permissions={permissions}
      alwaysOn={{ on: true, onChange: change, error: 'The setting could not be saved. (CHAT_SETTING_SAVE_FAILED)' }} />);
    expect(screen.getByRole('alert').textContent).toBe('The setting could not be saved. (CHAT_SETTING_SAVE_FAILED)');
  });
  it('offers history compaction under Agent behavior, with the "grow substantially" warning in its info tip (#119)', async () => {
    const change = vi.fn(), permissions = { enabled: true, canEdit: true, capabilities: [], onChange: vi.fn() };
    const dialog = (historyCompaction?: { on: boolean; busy?: boolean; error?: string; onChange: typeof change }) =>
      <ChatSettingsDialog open onClose={vi.fn()} displaySections={[]} permissions={permissions}
        displayExtra={<button type="button">Clean up chats</button>} {...(historyCompaction ? { historyCompaction } : {})} />;
    const { rerender } = render(dialog({ on: true, onChange: change }));
    const user = userEvent.setup();
    expect(screen.queryByRole('group', { name: 'Chat history' })).toBeNull();
    screen.getByRole('tab', { name: 'Display' }).focus();
    await user.keyboard('{End}');
    expect(screen.getByRole('tab', { name: 'Agent behavior' }).getAttribute('aria-selected')).toBe('true');
    const panel = screen.getByRole('tabpanel');
    const group = within(panel).getByRole('group', { name: 'Chat history' });
    const toggle = within(group).getByRole('switch', { name: 'Compact chat history' }) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    expect(toggle.getAttribute('aria-describedby')!.split(' ').map(id => document.getElementById(id)?.textContent)).toEqual([
      'Shrinks the saved history of finished chats. Chats that are still running are never touched.', HISTORY_COMPACTION_INFO]);
    expect(HISTORY_COMPACTION_INFO).toContain("Turning this off makes the app's memory and database grow substantially on long, screenshot-heavy chats.");
    const help = within(group).getByRole('button', { name: HISTORY_COMPACTION_INFO });
    expect(help.closest('label')).toBeNull();
    await user.click(help);
    expect(change).not.toHaveBeenCalled();
    // The host's own extra (chat cleanup) stays on Display.
    expect(screen.queryByRole('button', { name: 'Clean up chats' })).toBeNull();
    await user.click(toggle);
    expect(change).toHaveBeenCalledWith({ on: false });
    rerender(dialog({ on: false, busy: true, error: 'The setting could not be saved. (CHAT_SETTING_SAVE_FAILED)', onChange: change }));
    const busy = screen.getByRole('switch', { name: 'Compact chat history' }) as HTMLInputElement;
    expect([busy.checked, busy.disabled]).toEqual([false, true]);
    expect(within(group).getByRole('status').textContent).toBe('Saving…');
    expect(within(group).getByRole('alert').textContent).toBe('The setting could not be saved. (CHAT_SETTING_SAVE_FAILED)');
    await user.click(busy);
    expect(change).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('tab', { name: 'Agent permissions' }));
    expect(screen.queryByRole('switch', { name: 'Compact chat history' })).toBeNull();
    await user.click(screen.getByRole('tab', { name: 'Agent behavior' }));
    rerender(dialog());
    expect(screen.queryByRole('tab', { name: 'Agent behavior' })).toBeNull();
    expect(screen.getByRole('tabpanel', { name: 'Display' })).toBeTruthy();
  });
  it('shows a host-locked Always on as off and disabled, and hides it when the host offers none', async () => {
    const change = vi.fn(), permissions = { enabled: true, canEdit: true, capabilities: [], onChange: vi.fn() };
    const { unmount } = render(<ChatSettingsDialog open onClose={vi.fn()} displaySections={[]} permissions={permissions}
      alwaysOn={{ on: true, locked: true, onChange: change }} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: 'Agent behavior' }));
    const toggle = screen.getByRole('switch', { name: 'Always on' }) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    expect(toggle.disabled).toBe(true);
    expect(screen.getByText('Your host has turned Always on off for every chat.')).toBeTruthy();
    await user.click(toggle);
    expect(change).not.toHaveBeenCalled();
    unmount();
    render(<ChatSettingsDialog open onClose={vi.fn()} displaySections={[]} permissions={permissions} />);
    expect(screen.queryByRole('tab', { name: 'Agent behavior' })).toBeNull();
    await user.click(screen.getByRole('tab', { name: 'Agent permissions' }));
    expect(screen.queryByRole('switch', { name: 'Always on' })).toBeNull();
  });
});

it('offers memory only through the host port and reports its save state', async () => {
  const onChange = vi.fn();
  const props = { open: true, onClose: vi.fn(), displaySections: [],
    permissions: { enabled: false, canEdit: true, capabilities: [], onChange: vi.fn() } };
  const user = userEvent.setup();
  const view = render(<ChatSettingsDialog {...props} />);
  expect(screen.queryByRole('tab', { name: 'Agent behavior' })).toBeNull();
  view.rerender(<ChatSettingsDialog {...props} memory={{ on: false, onChange }} />);
  await user.click(screen.getByRole('tab', { name: 'Agent behavior' }));
  await user.click(screen.getByRole('switch', { name: 'Use memory' }));
  expect(onChange).toHaveBeenCalledWith({ on: true });
  view.rerender(<ChatSettingsDialog {...props} memory={{ on: true, busy: true, error: 'Save failed', onChange }} />);
  expect(screen.getByRole('switch', { name: 'Use memory' })).toBeDisabled();
  expect(screen.getByRole('alert')).toHaveTextContent('Save failed');
});
