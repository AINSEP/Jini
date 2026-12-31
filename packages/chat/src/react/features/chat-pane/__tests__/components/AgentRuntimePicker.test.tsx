import { act, fireEvent, render, screen, within } from '../../../../__tests__/ui-kit-render-support.js';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { AgentRuntimePicker } from '../../components/AgentRuntimePicker.js';
import { runtimePopoverPosition } from '../../hooks/useAgentRuntimePicker.hooks.js';
import { runtimeAgentStatus, runtimeAgentStatusDetail } from '../../components/RuntimePickerSections.js';
import { runtimeDropUpPosition } from '../../hooks/useRuntimeDropUp.hooks.js';
import { I18nContext } from '../../../../hooks/context.js';
import type { ChatPaneAgent, ChatPaneAgentSelection } from '../../types.js';

const agents: ChatPaneAgent[] = [
  {
    id: 'codex',
    name: 'Codex CLI',
    available: true,
    version: 'codex-cli 0.145.0',
    models: [
      { id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' },
      { id: 'gpt-5.6-terra', label: 'GPT-5.6-Terra' },
    ],
    reasoningOptions: [
      { id: 'medium', label: 'Medium' },
      { id: 'high', label: 'High' },
    ],
  },
  {
    id: 'claude',
    name: 'Claude Code',
    available: true,
    version: '2.1.201',
    models: [{ id: 'claude-sonnet-5', label: 'Claude Sonnet 5' }],
  },
  {
    id: 'missing',
    name: 'Missing Agent',
    available: false,
    diagnostic: 'Not found on PATH',
  },
];

function PickerHarness({
  onRescan,
  placement = 'up',
}: {
  onRescan?: () => void;
  placement?: 'up' | 'down';
}) {
  const value: ChatPaneAgentSelection = {
    agentId: 'codex',
    model: 'gpt-5.6-terra',
    reasoning: 'medium',
  };
  return (
    <AgentRuntimePicker
      agents={agents}
      value={value}
      onChange={vi.fn()}
      placement={placement}
      {...(onRescan === undefined ? {} : { onRescan })}
    />
  );
}

describe('AgentRuntimePicker', () => {
  it('mounts the runtime popover in the host column', async () => {
    const { container: column } = render(<div />);
    render(<AgentRuntimePicker agents={agents} value={{ agentId: 'codex' }} onChange={vi.fn()}
      popoverContainer={column} />);

    await userEvent.click(screen.getByRole('button', { name: 'Choose agent' }));

    expect(within(column).getByRole('dialog', { name: 'Choose agent' })).toBeInTheDocument();
  });

  it('lists a runtime with a retired reason as a disabled choice', async () => {
    render(<AgentRuntimePicker agents={[...agents, { id: 'old', name: 'Old CLI', retiredReason: 'No longer maintained' }]}
      value={{ agentId: 'codex' }} onChange={vi.fn()} />);
    await userEvent.click(screen.getAllByRole('button')[0]!);
    expect(screen.getByRole('radio', { name: 'Old CLI · No longer maintained' })).toBeDisabled();
  });

  it('shows the discovered Claude default and emits concrete IDs from the dynamic model list', async () => {
    const onChange = vi.fn();
    const claude: ChatPaneAgent = { id: 'claude', name: 'Claude Code', available: true, models: [
      { id: 'claude-sonnet-5', label: 'Claude Sonnet 5', identityKind: 'concrete' },
      { id: 'claude-opus-5-5[1m]', label: 'Default (recommended)', identityKind: 'concrete' },
    ], defaultModelResolution: { status: 'resolved', id: 'claude-opus-5-5[1m]', source: 'rpc', resolvedAt: '2026-10-08T00:00:00.000Z', launchFingerprint: 'fixture' } };
    const { rerender } = render(<AgentRuntimePicker agents={[claude]} value={{ agentId: 'claude' }} onChange={onChange} />);
    // The catalog has no display name for it, so the bar prettifies the id and drops "Claude";
    // the full name and the list read it friendly but exact, context suffix kept.
    expect(screen.getByRole('button', { name: 'Model: Claude Opus 5.5 [1m]' })).toHaveTextContent(/^Opus 5\.5$/);
    await userEvent.click(screen.getByRole('button', { name: /^Model:/ }));
    expect(screen.getByRole('menuitemradio', { name: 'Claude Opus 5.5 [1m]' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByText('Default (recommended)')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Claude Sonnet 5' }));
    expect(onChange).toHaveBeenCalledWith({ agentId: 'claude', model: 'claude-sonnet-5' });
    // No concrete model to offer: no model control at all rather than an empty menu.
    rerender(<AgentRuntimePicker agents={[{ ...claude, models: [], defaultModelResolution: { status: 'unresolved', reason: 'Discovery failed' } }]} value={{ agentId: 'claude' }} onChange={onChange} />);
    expect(screen.queryByRole('button', { name: /^Model:/ })).not.toBeInTheDocument();
  });

  it('uses the host translator for the trigger prompt and cached/offline catalog notes', async () => {
    const dictionary: Record<string, string> = { 'Choose model': 'Elegir modelo', Cached: 'En caché', 'Suggested models': 'Modelos sugeridos' };
    const t = (key: string) => dictionary[key] || key;
    const catalog = { source: 'cli' as const, freshness: 'stale' as const, fetchedAt: '2026-10-06T00:00:00.000Z', expiresAt: '2026-10-06T00:15:00.000Z', coverage: 'account' as const, launchFingerprint: 'scope' };
    const pickerAgent: ChatPaneAgent = { ...agents[0]!, modelCatalog: catalog };
    const view = (agent: ChatPaneAgent) => <I18nContext.Provider value={{ t, locale: 'es' }}><AgentRuntimePicker agents={[agent]} value={{ agentId: agent.id }} onChange={() => {}} /></I18nContext.Provider>;
    const { rerender } = render(view(pickerAgent));
    expect(screen.getByRole('button', { name: /^Model:/ })).toHaveTextContent('Elegir modelo');
    // The catalog note heads the model drop-up now that the model choice lives there.
    await userEvent.click(screen.getByRole('button', { name: /^Model:/ }));
    expect(within(screen.getByRole('menu', { name: 'Model' })).getByText('En caché · 2026-10-06T00:00:00.000Z')).toBeInTheDocument();
    rerender(view({ ...pickerAgent, modelCatalog: { ...catalog, freshness: 'offline-fallback' } }));
    expect(screen.getByText('Modelos sugeridos')).toBeInTheDocument();
  });
  // Popover summary/meta text: rendered during every popover test above for other reasons, so
  // v8 counted it covered while nothing asserted it. See ChatPane.test.tsx's own note.
  it('summarizes the selection, and says so plainly when nothing is selected', async () => {
    const { rerender } = render(
      <AgentRuntimePicker agents={agents} value={{ agentId: 'codex', model: 'gpt-5.6-terra' }} onChange={vi.fn()} />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Choose agent' }));
    // The summary shows the release token, not the CLI's whole `--version` line ('codex-cli 0.145.0').
    expect(screen.getByText('Codex CLI · 0.145.0 · GPT-5.6-Terra')).toBeInTheDocument();

    // An id matching no available agent is the fail-closed state the summary has to represent.
    rerender(<AgentRuntimePicker agents={agents} value={{ agentId: 'missing' }} onChange={vi.fn()} />);
    expect(screen.getByText('No agent selected')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose agent' })).toHaveTextContent('Choose agent');
  });

  it('marks the API mode as unconfigured and disables it until it is available', async () => {
    const { rerender } = render(
      <AgentRuntimePicker agents={agents} value={{ agentId: 'codex' }} onChange={vi.fn()} />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Choose agent' }));

    expect(screen.getByText('not configured')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Use API · BYOK/ })).toBeDisabled();

    rerender(
      <AgentRuntimePicker agents={agents} value={{ agentId: 'codex' }} onChange={vi.fn()} apiModeAvailable />,
    );
    expect(screen.queryByText('not configured')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Use API · BYOK/ })).toBeEnabled();
  });

  it('offers "Set up" on the API row while it is unavailable, without switching the mode', async () => {
    const onConfigureApi = vi.fn();
    const onExecutionModeChange = vi.fn();
    render(
      <AgentRuntimePicker
        agents={agents}
        value={{ agentId: 'codex' }}
        onChange={vi.fn()}
        onConfigureApi={onConfigureApi}
        onExecutionModeChange={onExecutionModeChange}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Choose agent' }));

    const apiRow = screen.getByRole('button', { name: /Use API · BYOK/ });
    expect(apiRow).toBeEnabled();
    expect(apiRow).toHaveTextContent('Set up');
    expect(screen.queryByText('not configured')).not.toBeInTheDocument();

    await userEvent.click(apiRow);
    expect(onConfigureApi).toHaveBeenCalledTimes(1);
    expect(onExecutionModeChange).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'Choose agent' })).not.toBeInTheDocument();
  });

  it('says the key is saved where the host has no API chat mode to switch to', async () => {
    const onConfigureApi = vi.fn();
    render(
      <AgentRuntimePicker
        agents={agents}
        value={{ agentId: 'codex' }}
        onChange={vi.fn()}
        onConfigureApi={onConfigureApi}
        byokRuntime={{ keySaved: true }}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Choose agent' }));

    const apiRow = screen.getByRole('button', { name: /Use API · BYOK/ });
    expect(apiRow).toHaveTextContent('Key saved');
    expect(apiRow).not.toHaveTextContent('Set up');
    // The row still opens the host's key form, to replace or remove the key.
    await userEvent.click(apiRow);
    expect(onConfigureApi).toHaveBeenCalledTimes(1);
  });

  it('keeps the API row disabled as "not configured" when the host gives no way to set it up', async () => {
    render(<AgentRuntimePicker agents={agents} value={{ agentId: 'codex' }} onChange={vi.fn()} onExecutionModeChange={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Choose agent' }));

    expect(screen.getByRole('button', { name: /Use API · BYOK/ })).toBeDisabled();
    expect(screen.getByText('not configured')).toBeInTheDocument();
    expect(screen.queryByText('Set up')).not.toBeInTheDocument();
  });

  it('switches to API mode, not the setup action, once the API is available', async () => {
    const onConfigureApi = vi.fn();
    const onExecutionModeChange = vi.fn();
    render(
      <AgentRuntimePicker
        agents={agents}
        value={{ agentId: 'codex' }}
        onChange={vi.fn()}
        apiModeAvailable
        onConfigureApi={onConfigureApi}
        onExecutionModeChange={onExecutionModeChange}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Choose agent' }));

    expect(screen.queryByText('Set up')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Use API · BYOK/ }));
    expect(onExecutionModeChange).toHaveBeenCalledWith('api');
    expect(onConfigureApi).not.toHaveBeenCalled();
  });

  it('maps known and fallback runtime presentation details', () => {
    expect(runtimeAgentStatus({ agent: {
      id: 'missing',
      name: 'Missing',
      available: false,
      diagnostic: 'Custom diagnostic',
    } })).toBe('Custom diagnostic');
    expect(runtimeAgentStatus({ agent: { id: 'missing', name: 'Missing', available: false } }))
      .toBe('Not found on PATH');
    expect(runtimeAgentStatus({ agent: { id: 'auth', name: 'Auth', authStatus: 'missing' } }))
      .toBe('Installed · sign-in required');
    expect(runtimeAgentStatus({ agent: { id: 'versioned', name: 'Versioned', version: '1.2.3' } }))
      .toBe('1.2.3');
    expect(runtimeAgentStatus({ agent: { id: 'installed', name: 'Installed' } })).toBe('Installed');
    expect(runtimeAgentStatus({ agent: { id: 'blank', name: 'Blank', version: '  ' } })).toBe('Installed');

  });

  // Regression: Hermes's whole `--version` line sat in the status cell and overlapped the agent name.
  const hermesLine = 'Hermes Agent vgit.64a0dbb (2026.9.24) · stable · local 64a0dbbceddb';

  it('shows a CLI version as its release token and keeps the whole line for the tooltip', () => {
    const hermes: ChatPaneAgent = { id: 'hermes', name: 'Hermes', available: true, version: hermesLine };
    expect(runtimeAgentStatus({ agent: hermes })).toBe('2026.9.24');
    expect(runtimeAgentStatusDetail({ agent: hermes })).toBe(hermesLine);
    // Not a version: the tooltip repeats the status, which the cell may have ellipsized.
    expect(runtimeAgentStatusDetail({ agent: { id: 'gone', name: 'Gone', available: false, diagnostic: 'Custom diagnostic' } }))
      .toBe('Custom diagnostic');
    expect(runtimeAgentStatusDetail({ agent: { id: 'auth', name: 'Auth', authStatus: 'missing', version: hermesLine } }))
      .toBe('Installed · sign-in required');
  });

  it('renders the short version in the picker row with the raw line as the status title', async () => {
    const withHermes: ChatPaneAgent[] = [...agents, { id: 'hermes', name: 'Hermes', available: true, version: hermesLine }];
    render(<AgentRuntimePicker agents={withHermes} value={{ agentId: 'codex' }} onChange={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Choose agent' }));

    const row = screen.getByRole('radio', { name: 'Hermes · 2026.9.24' });
    const status = row.querySelector('.jini-runtime-agent__status');
    expect(status).toHaveTextContent(/^2026\.9\.24$/);
    expect(status).toHaveAttribute('title', hermesLine);
  });

  it('calculates bounded upward and downward portal geometry', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 768 });
    const middle = {
      left: 400,
      width: 120,
      top: 500,
      bottom: 540,
    } as DOMRect;
    expect(runtimePopoverPosition({ trigger: middle, placement: 'up' })).toMatchObject({
      left: 300,
      bottom: 276,
      width: 320,
      maxHeight: 480,
    });
    expect(runtimePopoverPosition({ trigger: middle, placement: 'down' })).toMatchObject({
      left: 300,
      top: 548,
      width: 320,
      maxHeight: 208,
    });

    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 300 });
    expect(runtimePopoverPosition({ trigger: { ...middle, left: -200, top: 50 } as DOMRect, placement: 'up' }))
      .toMatchObject({ left: 12, width: 276, maxHeight: 30 });
    expect(runtimePopoverPosition({ trigger: { ...middle, left: 500, bottom: 700 } as DOMRect, placement: 'down' }))
      .toMatchObject({ left: 12, top: 708, maxHeight: 48 });
  });

  it('keeps the agent-icon popover inside the composer box in a narrow dock', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 915 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 768 });
    // Centred on an icon near the dock's left edge it would start at 490, past the composer's 553.
    const icon = { left: 636, width: 28, top: 700, bottom: 728 } as DOMRect;
    expect(runtimePopoverPosition({ trigger: icon, placement: 'up' }, { bounds: { left: 553, right: 898 } }))
      .toMatchObject({ left: 553, width: 320 });
    // A composer narrower than the popover narrows it to the composer's width.
    expect(runtimePopoverPosition({ trigger: icon, placement: 'down' }, { bounds: { left: 553, right: 843 } }))
      .toMatchObject({ left: 553, width: 290 });
    expect(runtimePopoverPosition({ trigger: icon, placement: 'up' }, { bounds: { left: 553, right: 843 } }))
      .toMatchObject({ left: 553, width: 290 });
  });

  it('anchors drop-ups above their trigger, right-aligned and clamped into the viewport', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
    // The cluster sits at the bar's trailing edge, so the menu's right edge meets the trigger's.
    const trigger = { left: 230, right: 350, top: 800, width: 120, bottom: 832 } as DOMRect;
    expect(runtimeDropUpPosition({ trigger, width: 260 })).toMatchObject({
      position: 'fixed', left: 90, bottom: 50, width: 260, maxHeight: 320,
    });
    // Near the left edge it slides right; on a tiny viewport it narrows and its height follows the room above.
    expect(runtimeDropUpPosition({ trigger: { ...trigger, left: 0, right: 120 } as DOMRect, width: 260 })).toMatchObject({ left: 12 });
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 200 });
    expect(runtimeDropUpPosition({ trigger: { ...trigger, left: 60, right: 180, top: 100 } as DOMRect, width: 260 }))
      .toMatchObject({ left: 12, width: 176, maxHeight: 82 });
    // Inside a narrow dock it stays within the composer box instead of spilling onto the page.
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 915 });
    expect(runtimeDropUpPosition({ trigger: { ...trigger, left: 685, right: 773 } as DOMRect, width: 260 }, { bounds: { left: 553, right: 898 } }))
      .toMatchObject({ left: 553, width: 260 });
    expect(runtimeDropUpPosition({ trigger: { ...trigger, left: 685, right: 773 } as DOMRect, width: 260 }, { bounds: { left: 600, right: 798 } }))
      .toMatchObject({ left: 600, width: 198 });
  });

  it('renders the reference runtime menu structure with agents, model, and reasoning', async () => {
    render(<PickerHarness />);
    await userEvent.click(screen.getByRole('button', { name: 'Choose agent' }));

    expect(screen.getByRole('dialog', { name: 'Choose agent' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Codex CLI/ })).toHaveFocus();
    expect(screen.getByText('Local CLI')).toBeInTheDocument();
    expect(screen.getByText('Use Local CLI')).toBeInTheDocument();
    expect(screen.getByText('Use API · BYOK')).toBeInTheDocument();
    expect(screen.getByText('Code agent')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Claude Code/ })).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: /Missing Agent/ })).not.toBeInTheDocument();
    // Each rendered agent's own icon is @jini-ai/ui's bundled data URI (see AgentIcon.tsx's
    // BUNDLED_ICON_URLS doc) rather than a `/agent-icons/<id>.svg` host path — scoped per-radio
    // rather than a document-wide selector so this still proves each specific agent got an icon,
    // not just that some data-URI <img> exists somewhere on the page.
    expect(
      screen.getByRole('radio', { name: /Codex CLI/ }).querySelector('img[src^="data:image/svg+xml;base64,"]'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('radio', { name: /Claude Code/ }).querySelector('img[src^="data:image/svg+xml;base64,"]'),
    ).toBeInTheDocument();
    // Model and Reasoning moved to the composer-bar drop-ups (owner 2026-10-18).
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByText('Suggested models')).not.toBeInTheDocument();
  });

  it('closes after an agent selection and keeps model and reasoning available', async () => {
    const onChange = vi.fn();
    render(
      <AgentRuntimePicker
        agents={agents}
        value={{ agentId: 'codex', model: 'gpt-5.6-terra', reasoning: 'medium' }}
        onChange={onChange}
      />,
    );
    const trigger = screen.getByRole('button', { name: 'Choose agent' });
    await userEvent.click(trigger);
    await userEvent.click(screen.getByRole('radio', { name: /Claude Code/ }));
    expect(onChange).toHaveBeenCalledWith({ agentId: 'claude', model: 'claude-sonnet-5' });
    expect(screen.queryByRole('dialog', { name: 'Choose agent' })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    await userEvent.click(screen.getByRole('button', { name: /^Model:/ }));
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'GPT-6.1 Sol' }));
    expect(onChange).toHaveBeenCalledWith({
      agentId: 'codex',
      model: 'gpt-6.1-sol',
      reasoning: 'medium',
    });
    await userEvent.click(screen.getByRole('button', { name: /^Reasoning:/ }));
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'High' }));
    expect(onChange).toHaveBeenCalledWith({
      agentId: 'codex',
      model: 'gpt-5.6-terra',
      reasoning: 'high',
    });
  });

  it('shows the short model name in the bar and the full name in a tooltip on hover and focus', async () => {
    const user = userEvent.setup();
    render(<AgentRuntimePicker agents={agents} value={{ agentId: 'codex', model: 'gpt-5.6-terra' }} onChange={vi.fn()} />);
    const model = screen.getByRole('button', { name: 'Model: GPT-5.6-Terra' });
    expect(model).toHaveTextContent(/^5\.6 Terra$/);
    // The styled bubble replaces the native title, which would stack a second tooltip on it.
    expect(model).not.toHaveAttribute('title');
    const bubble = () => document.body.querySelector('.jini-ui-info-tip-bubble');
    await user.hover(model);
    expect(bubble()).toHaveTextContent('GPT-5.6-Terra');
    await user.unhover(model);
    expect(bubble()).toBeNull();
    act(() => model.focus());
    expect(bubble()).toHaveTextContent('GPT-5.6-Terra');
    await user.keyboard('{Escape}');
    expect(bubble()).toBeNull();
    // A label the bar shows unshortened (the effort) keeps its plain title and gets no bubble.
    const effort = screen.getByRole('button', { name: 'Reasoning: Medium' });
    expect(effort).toHaveAttribute('title', 'Medium');
    await user.hover(effort);
    expect(bubble()).toBeNull();
    // Opening the menu hides it: the list already shows the full name.
    await user.click(model);
    expect(screen.getByRole('menu', { name: 'Model' })).toBeInTheDocument();
    expect(bubble()).toBeNull();
  });

  it('shows the host footer under the reasoning-effort levels', async () => {
    const user = userEvent.setup();
    render(<AgentRuntimePicker agents={agents} value={{ agentId: 'codex', model: 'gpt-5.6-terra', reasoning: 'medium' }}
      onChange={vi.fn()} effortMenuFooter={<button type="button">Effort settings</button>} />);

    await user.click(screen.getByRole('button', { name: 'Reasoning: Medium' }));

    expect(screen.getByRole('button', { name: 'Effort settings' })).toBeInTheDocument();
  });

  it('picks model and reasoning effort from composer-bar drop-ups that open above the trigger', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 768 });
    const { rerender } = render(
      <AgentRuntimePicker
        agents={agents}
        value={{ agentId: 'codex', model: 'gpt-5.6-terra', reasoning: 'medium' }}
        onChange={onChange}
      />,
    );
    expect(screen.getByRole('button', { name: 'Choose agent' })).toHaveAttribute('title', 'Codex CLI · GPT-5.6-Terra');
    const model = screen.getByRole('button', { name: 'Model: GPT-5.6-Terra' });
    const effort = screen.getByRole('button', { name: 'Reasoning: Medium' });
    expect(effort).toHaveTextContent('Medium');

    // Keyboard: ArrowUp opens with the current choice focused, arrows rove, Escape returns focus.
    effort.focus();
    await user.keyboard('{ArrowUp}');
    const effortMenu = screen.getByRole('menu', { name: 'Reasoning' });
    expect(effortMenu.style.bottom).not.toBe('');
    expect(effortMenu.style.top).toBe('');
    expect(screen.getByRole('menuitemradio', { name: 'Medium' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitemradio', { name: 'High' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(effort).toHaveFocus();
    expect(onChange).not.toHaveBeenCalled();

    // Pointer: pick, the menu closes, and focus goes back to the trigger.
    await user.click(effort);
    await user.click(screen.getByRole('menuitemradio', { name: 'High' }));
    expect(onChange).toHaveBeenLastCalledWith({ agentId: 'codex', model: 'gpt-5.6-terra', reasoning: 'high' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(effort).toHaveFocus();

    await user.click(model);
    expect(within(screen.getByRole('menu', { name: 'Model' })).getAllByRole('menuitemradio').map((item) => item.textContent))
      .toEqual(['GPT-6.1 Sol', 'GPT-5.6-Terra']);
    expect(screen.getByRole('menuitemradio', { name: 'GPT-5.6-Terra' })).toHaveAttribute('aria-checked', 'true');
    // An outside click dismisses without choosing; Tab does too.
    await user.click(document.body);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    await user.click(model);
    await user.keyboard('{Tab}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();

    // An agent with no reasoning options gets no effort control at all, rather than an empty one.
    rerender(<AgentRuntimePicker agents={agents} value={{ agentId: 'claude', model: 'claude-sonnet-5' }} onChange={onChange} />);
    expect(screen.queryByRole('button', { name: /^Reasoning:/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Model: Claude Sonnet 5' })).toHaveTextContent(/^Sonnet 5$/);
    // Local mode's trigger is the icon alone, so it is marked never to shrink under its icon.
    expect(screen.getByRole('button', { name: 'Choose agent' })).toHaveClass('jini-runtime-trigger--icon-only');

    // API mode: neither CLI menu; the trigger names the provider's model and the popover keeps its picker.
    rerender(
      <AgentRuntimePicker
        agents={agents}
        value={{ agentId: 'codex', model: 'gpt-5.6-terra', reasoning: 'medium' }}
        onChange={onChange}
        executionMode="api"
        apiModeAvailable
        byokRuntime={{ providerLabel: 'Google Gemini', model: 'gemini-2.5-flash-lite' }}
      />,
    );
    expect(screen.queryByRole('button', { name: /^Model:/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Reasoning:/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose agent' })).toHaveTextContent('2.5 Flash…');
    expect(screen.getByRole('button', { name: 'Choose agent' })).toHaveAttribute('title', 'Google Gemini · gemini-2.5-flash-lite');
    expect(screen.getByRole('button', { name: 'Choose agent' })).not.toHaveClass('jini-runtime-trigger--icon-only');
  });

  it('supports upward/downward portal placement, Escape dismissal, and rescanning', async () => {
    const onRescan = vi.fn();
    const { rerender } = render(<PickerHarness onRescan={onRescan} />);
    await userEvent.click(screen.getByRole('button', { name: 'Choose agent' }));
    const upward = screen.getByRole('dialog', { name: 'Choose agent' });
    expect(upward.style.bottom).not.toBe('');
    await userEvent.click(screen.getByRole('button', { name: 'Rescan PATH' }));
    expect(onRescan).toHaveBeenCalledTimes(1);
    await userEvent.keyboard('x');
    expect(screen.getByRole('dialog', { name: 'Choose agent' })).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Choose agent' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose agent' })).toHaveFocus();

    rerender(<PickerHarness placement="down" />);
    await userEvent.click(screen.getByRole('button', { name: 'Choose agent' }));
    expect(screen.getByRole('dialog', { name: 'Choose agent' }).style.top).not.toBe('');
    await userEvent.click(document.body);
    expect(screen.queryByRole('dialog', { name: 'Choose agent' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose agent' })).not.toHaveFocus();
  });

  it('leaves focus on the message box clicked after choosing another assistant', async () => {
    const user = userEvent.setup();
    function PickerBesideMessageBox() {
      const [value, setValue] = useState<ChatPaneAgentSelection>({ agentId: 'codex', model: 'gpt-5.6-terra' });
      return (
        <>
          <textarea aria-label="Message" />
          <AgentRuntimePicker agents={agents} value={value} onChange={setValue} />
        </>
      );
    }
    render(<PickerBesideMessageBox />);
    await user.click(screen.getByRole('button', { name: 'Choose agent' }));
    await user.click(screen.getByRole('radio', { name: /Claude Code/ }));

    const box = screen.getByRole('textbox', { name: 'Message' });
    await user.click(box);
    expect(screen.queryByRole('dialog', { name: 'Choose agent' })).not.toBeInTheDocument();
    // Anything the dismissal deferred has run by now.
    await act(() => new Promise<void>((resolve) => { setTimeout(resolve, 0); }));
    await user.keyboard('hello');
    expect(box).toHaveValue('hello');
    expect(box).toHaveFocus();
  });

  it('renders a safe empty state when no usable agent exists', async () => {
    render(
      <AgentRuntimePicker
        agents={[]}
        value={{ agentId: '' }}
        onChange={() => {}}
      />,
    );
    expect(screen.getByText('Choose agent')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Choose agent' }));
    expect(screen.getByText('No available code agents')).toBeInTheDocument();
    expect(screen.queryByText('Scanning PATH…')).not.toBeInTheDocument();
  });

  /**
   * The defect these cover: every label and control in the popover used to come from the detected
   * CLI inventory regardless of `executionMode`, so an operator on BYOK saw a CLI marked
   * "selected", a model reading "Default model", and a Rescan PATH button — none of which affects
   * an API turn, and all of which named a runtime that was not going to answer.
   */
  describe('in API · BYOK mode', () => {
    const renderApi = (byokRuntime?: { providerLabel?: string; model?: string; iconId?: string }) =>
      render(
        <AgentRuntimePicker
          agents={agents}
          value={{ agentId: 'claude', model: 'default' }}
          onChange={() => {}}
          onRescan={() => {}}
          executionMode="api"
          apiModeAvailable
          {...(byokRuntime ? { byokRuntime } : {})}
        />,
      );

    it('shows the BYOK model and none of the local-CLI controls', async () => {
      renderApi({ providerLabel: 'Google Gemini', model: 'gemini-2.5-flash-lite' });
      await userEvent.click(screen.getByRole('button', { name: 'Choose agent' }));

      const dialog = screen.getByRole('dialog');
      expect(within(dialog).getByText('gemini-2.5-flash-lite')).toBeInTheDocument();

      // The four things that used to render here and describe the wrong runtime. `Claude Code` is
      // still the stored CLI selection — it just must not be presented as what will run.
      expect(within(dialog).queryByRole('radiogroup')).not.toBeInTheDocument();
      expect(within(dialog).queryByText('Claude Code')).not.toBeInTheDocument();
      expect(within(dialog).queryByRole('combobox')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Rescan PATH' })).not.toBeInTheDocument();
    });

    // AgentIcon's <img> is aria-hidden (it's decorative; the trigger's accessible name is its
    // aria-label), so it has to be found by querySelector rather than role — same reason the
    // reference structure test above (line ~161) queries agent-icon <img>s that way, not by role.
    it('shows the provider brand mark on the trigger when byokRuntime supplies an iconId', async () => {
      renderApi({ providerLabel: 'Google Gemini', model: 'gemini-2.5-flash-lite', iconId: 'gemini' });
      const trigger = screen.getByRole('button', { name: 'Choose agent' });
      // @jini-ai/ui's bundled data URI, not a `/agent-icons/<id>.svg` host path — see the comment
      // on the reference-structure test above.
      expect(trigger.querySelector('img[src^="data:image/svg+xml;base64,"]')).toBeInTheDocument();
    });

    it('falls back to a generic link glyph when byokRuntime has no iconId', async () => {
      renderApi({ providerLabel: 'Google Gemini', model: 'gemini-2.5-flash-lite' });
      const trigger = screen.getByRole('button', { name: 'Choose agent' });
      // No <img> at all — the fallback is the RemixIcon glyph, not a broken/missing brand asset.
      expect(trigger.querySelector('img')).not.toBeInTheDocument();
    });

    it('names the provider and model on the collapsed trigger, not the selected CLI', async () => {
      renderApi({ providerLabel: 'Google Gemini', model: 'gemini-2.5-flash-lite' });

      const trigger = screen.getByRole('button', { name: 'Choose agent' });
      expect(within(trigger).getByText('Google Gemini')).toBeInTheDocument();
      // The bar shows at most 10 characters of the model; the full name stays in the tooltip.
      expect(within(trigger).getByText('2.5 Flash…')).toBeInTheDocument();
      expect(trigger).toHaveAttribute('title', 'Google Gemini · gemini-2.5-flash-lite');
      expect(within(trigger).queryByText('Claude Code')).not.toBeInTheDocument();
      expect(within(trigger).queryByText('Default model')).not.toBeInTheDocument();
    });

    it('falls back to a generic mode name rather than to a CLI label when nothing is configured', async () => {
      renderApi();
      const trigger = screen.getByRole('button', { name: 'Choose agent' });
      expect(within(trigger).getByText('API · BYOK')).toBeInTheDocument();
      expect(within(trigger).getByText('No model configured')).toBeInTheDocument();
      expect(within(trigger).queryByText('Claude Code')).not.toBeInTheDocument();
    });

    it('serves the provider mark from a host-vendored icon directory when agentIconBasePath is set', () => {
      render(
        <AgentRuntimePicker
          agents={agents}
          value={{ agentId: 'claude' }}
          onChange={() => {}}
          executionMode="api"
          apiModeAvailable
          byokRuntime={{ providerLabel: 'Google Gemini', model: 'gemini-2.5-flash-lite', iconId: 'gemini' }}
          agentIconBasePath="/vendor-icons"
        />,
      );
      const trigger = screen.getByRole('button', { name: 'Choose agent' });
      expect(trigger.querySelector('img')).toHaveAttribute('src', '/vendor-icons/gemini.svg');
    });

    it('offers the model picker with nothing chosen and no "set a model" warning when no model is configured yet', async () => {
      render(
        <AgentRuntimePicker
          agents={agents}
          value={{ agentId: 'claude' }}
          onChange={() => {}}
          executionMode="api"
          apiModeAvailable
          byokRuntime={{ providerLabel: 'Google Gemini', models: [{ id: 'gemini-3.1-pro-preview', label: 'gemini-3.1-pro-preview' }] }}
          onByokModelChange={() => {}}
        />,
      );
      await userEvent.click(screen.getByRole('button', { name: 'Choose agent' }));
      expect(document.querySelector('.jini-runtime-byok-model .jini-select-trigger')).toBeInTheDocument();
      expect(screen.queryByText('Set a model in the BYOK settings before sending a message.')).not.toBeInTheDocument();
    });

    it('renders a real model picker when the host supplies a list and a writer', async () => {
      const onByokModelChange = vi.fn();
      render(
        <AgentRuntimePicker
          agents={agents}
          value={{ agentId: 'claude' }}
          onChange={() => {}}
          executionMode="api"
          apiModeAvailable
          byokRuntime={{
            providerLabel: 'Google Gemini',
            model: 'gemini-2.5-flash-lite',
            models: [
              { id: 'gemini-2.5-flash-lite', label: 'gemini-2.5-flash-lite' },
              { id: 'gemini-3.1-pro-preview', label: 'gemini-3.1-pro-preview' },
            ],
          }}
          onByokModelChange={onByokModelChange}
        />,
      );
      await userEvent.click(screen.getByRole('button', { name: 'Choose agent' }));
      await userEvent.click(document.querySelector('.jini-runtime-byok-model .jini-select-trigger')!);
      await userEvent.click(screen.getByRole('option', { name: 'gemini-3.1-pro-preview' }));

      // The "stay in sync" contract: the picker reports the choice rather than owning it, so the
      // host's stored config stays the single source both this and the settings screens read.
      expect(onByokModelChange.mock.calls).toEqual([['gemini-3.1-pro-preview']]);
    });

    it.each([
      ['data-theme', 'light'],
      ['data-color-scheme', 'dark'],
    ] as const)('carries the origin %s through the runtime and model portals', async (attribute, scheme) => {
      render(
        <div {...{ [attribute]: scheme }}>
          <AgentRuntimePicker
            agents={agents}
            value={{ agentId: 'claude' }}
            onChange={() => {}}
            executionMode="api"
            apiModeAvailable
            byokRuntime={{
              providerLabel: 'Google Gemini',
              model: 'gemini-2.5-flash-lite',
              models: [{ id: 'gemini-2.5-flash-lite', label: 'gemini-2.5-flash-lite' }],
            }}
            onByokModelChange={() => {}}
          />
        </div>,
      );
      await userEvent.click(screen.getByRole('button', { name: 'Choose agent' }));
      await userEvent.click(document.querySelector('.jini-runtime-byok-model .jini-select-trigger')!);

      // The POPOVER is what has to carry the theme: it portals to `document.body`, so the host's
      // theme boundary is not an ancestor of anything inside it.
      const popover = document.querySelector('.jini-runtime-popover');
      expect(popover?.getAttribute('data-theme')).toBe(scheme);

      // The trigger rides inside the popover and inherits. The MENU portals again — `CustomSelect`
      // defaults `portal` to true — so it is a sibling of the popover in `document.body` and has to
      // carry the theme itself. Two hops, and both must hold: the popover copies from the host, and
      // the menu copies from the popover. Both portals need the same scheme as the trigger.
      const menu = document.querySelector('.jini-select-menu');
      const trigger = document.querySelector('.jini-select-trigger');
      expect(popover?.contains(trigger)).toBe(true);
      expect(menu).not.toBeNull();
      expect(menu?.getAttribute('data-theme')).toBe(scheme);
    });

    /** Opening that portaled menu is a mousedown on a node that is a descendant of neither the
     *  trigger nor the popover, so the dismiss handler would read it as an outside click. */
    it('does not close the popover when the portaled model menu is opened', async () => {
      render(
        <AgentRuntimePicker
          agents={agents}
          value={{ agentId: 'claude' }}
          onChange={() => {}}
          executionMode="api"
          apiModeAvailable
          byokRuntime={{
            providerLabel: 'Google Gemini',
            model: 'gemini-2.5-flash-lite',
            models: [
              { id: 'gemini-2.5-flash-lite', label: 'gemini-2.5-flash-lite' },
              { id: 'gemini-3.1-pro-preview', label: 'gemini-3.1-pro-preview' },
            ],
          }}
          onByokModelChange={() => {}}
        />,
      );
      await userEvent.click(screen.getByRole('button', { name: 'Choose agent' }));
      await userEvent.click(document.querySelector('.jini-runtime-byok-model .jini-select-trigger')!);
      await userEvent.click(screen.getByRole('option', { name: 'gemini-3.1-pro-preview' }));

      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    it('still restores the whole local-CLI surface on a switch back', async () => {
      const { rerender } = renderApi({ providerLabel: 'Google Gemini', model: 'gemini-2.5-flash-lite' });
      await userEvent.click(screen.getByRole('button', { name: 'Choose agent' }));
      rerender(
        <AgentRuntimePicker
          agents={agents}
          value={{ agentId: 'claude', model: 'default' }}
          onChange={() => {}}
          onRescan={() => {}}
          executionMode="local"
          apiModeAvailable
        />,
      );

      // The point: hiding the CLI surface in API mode must not have dropped the stored selection.
      const dialog = screen.getByRole('dialog');
      expect(within(dialog).getByRole('radiogroup')).toBeInTheDocument();
      expect(within(dialog).getByText('Claude Code')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Rescan PATH' })).toBeInTheDocument();
      expect(within(dialog).queryByText('gemini-2.5-flash-lite')).not.toBeInTheDocument();
    });
  });

  it('switches configured execution modes and describes an offline local runtime', async () => {
    const onExecutionModeChange = vi.fn();
    const { rerender } = render(
      <AgentRuntimePicker
        agents={agents}
        value={{ agentId: 'codex' }}
        onChange={() => {}}
        executionMode="api"
        apiModeAvailable
        onExecutionModeChange={onExecutionModeChange}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Choose agent' }));
    // Scoped to the popover: with no `byokRuntime` supplied the trigger ALSO falls back to this
    // same generic mode name, so an unscoped `getByText` now matches two nodes.
    expect(within(screen.getByRole('dialog')).getByText('API · BYOK')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Use Local CLI' }));
    await userEvent.click(screen.getByRole('button', { name: 'Use API · BYOK' }));
    expect(onExecutionModeChange.mock.calls).toEqual([['local'], ['api']]);

    rerender(
      <AgentRuntimePicker
        agents={agents}
        value={{ agentId: 'codex' }}
        onChange={() => {}}
        daemonOnline={false}
      />,
    );
    expect(screen.getByText('offline')).toBeInTheDocument();
  });

  it('covers optional runtime metadata and selection fields', async () => {
    const onChange = vi.fn();
    const sparseAgents: ChatPaneAgent[] = [
      {
        id: 'antigravity',
        name: 'Antigravity',
        available: true,
        authStatus: 'missing',
        models: [{ id: 'flash', label: 'Flash' }],
        reasoningOptions: [{ id: 'high', label: 'High' }],
      },
      { id: 'zed', name: 'Zed Agent', available: true },
    ];
    const { rerender } = render(
      <AgentRuntimePicker
        agents={sparseAgents}
        value={{ agentId: 'antigravity' }}
        onChange={onChange}
        onRescan={() => {}}
        scanning
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Choose agent' }));
    expect(screen.getByRole('radio', { name: /Antigravity · Installed · sign-in required/ }))
      .toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Zed Agent · Installed/ })).toBeInTheDocument();
    expect(screen.getByText('Scanning PATH…')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: /Zed Agent/ }));
    expect(onChange).toHaveBeenCalledWith({ agentId: 'zed' });
    await userEvent.click(screen.getByRole('button', { name: /^Model:/ }));
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Flash' }));
    expect(onChange).toHaveBeenCalledWith({ agentId: 'antigravity', model: 'flash' });
    await userEvent.click(screen.getByRole('button', { name: /^Reasoning:/ }));
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'High' }));
    expect(onChange).toHaveBeenCalledWith({ agentId: 'antigravity', reasoning: 'high' });
    rerender(
      <AgentRuntimePicker
        agents={sparseAgents}
        value={{ agentId: 'zed' }}
        onChange={onChange}
      />,
    );
    expect(screen.queryByRole('button', { name: /^Model:/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Reasoning:/ })).not.toBeInTheDocument();
  });

  it('wraps Tab focus inside the dialog and roves between its buttons', async () => {
    const user = userEvent.setup();
    render(<PickerHarness onRescan={() => {}} />);
    await user.click(screen.getByRole('button', { name: 'Choose agent' }));

    const firstControl = screen.getByRole('button', { name: /Use Local CLI/ });
    const lastControl = screen.getByRole('button', { name: 'Rescan PATH' });
    firstControl.focus();
    await user.keyboard('{Shift>}{Tab}{/Shift}');
    expect(lastControl).toHaveFocus();
    await user.keyboard('{Tab}');
    expect(firstControl).toHaveFocus();

    // Tab from a control that is neither the first nor the last must NOT wrap — the wrap-around
    // handler should decline (return `null`) and let the browser's native Tab behavior take over,
    // which means no `preventDefault()` call. `userEvent.keyboard` doesn't actually move focus for
    // a plain (non-wrapping) Tab in jsdom, so dispatching directly and reading `defaultPrevented`
    // is the only way to observe "declined" versus "handled".
    const middleControl = screen.getByRole('radio', { name: /Codex CLI/ });
    middleControl.focus();
    const nativeTab = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Tab' });
    expect(middleControl.dispatchEvent(nativeTab)).toBe(true);
    expect(nativeTab.defaultPrevented).toBe(false);
    expect(middleControl).toHaveFocus();

    firstControl.focus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('radio', { name: /Claude Code/ })).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(firstControl).toHaveFocus();
    await user.keyboard('{End}');
    expect(lastControl).toHaveFocus();
    await user.keyboard('{Home}');
    expect(firstControl).toHaveFocus();
  });

  /**
   * The defect: a runtime with no MCP-injection mechanism (aider, antigravity, pi — see
   * `@jini-ai/agent-runtime`'s `runtimeSupportsExternalTools` doc) silently ran with zero tools,
   * with nothing in the picker telling the operator why. `ChatPaneAgent.supportsTools` is the host's
   * per-agent projection of that def-level fact; this only asserts the picker's own reaction to it,
   * not the derivation itself (covered by `registry.test.ts`).
   */
  it('serves the CLI marks on the trigger and in the agent list from a host-vendored icon directory', async () => {
    render(
      <AgentRuntimePicker agents={agents} value={{ agentId: 'codex' }} onChange={() => {}} agentIconBasePath="/vendor-icons" />,
    );
    const trigger = screen.getByRole('button', { name: 'Choose agent' });
    expect(trigger.querySelector('img')).toHaveAttribute('src', '/vendor-icons/codex.svg');
    await userEvent.click(trigger);
    const radio = screen.getByRole('radio', { name: /Claude Code/ });
    expect(radio.querySelector('img')).toHaveAttribute('src', '/vendor-icons/claude.svg');
  });

  it('badges a runtime that cannot receive tools, and leaves tool-capable ones unbadged', async () => {
    const mixedAgents: ChatPaneAgent[] = [
      { id: 'claude', name: 'Claude Code', available: true, supportsTools: true },
      { id: 'pi', name: 'Pi', available: true, supportsTools: false },
      // No `supportsTools` at all (older host payload) must not be treated as tool-less.
      { id: 'zed', name: 'Zed Agent', available: true },
    ];
    render(
      <AgentRuntimePicker agents={mixedAgents} value={{ agentId: 'claude' }} onChange={() => {}} />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Choose agent' }));

    const piRow = screen.getByRole('radio', { name: /Pi/ });
    expect(within(piRow).getByText('No tools')).toBeInTheDocument();
    expect(within(piRow).getByText('No tools')).toHaveAttribute(
      'title',
      "This CLI has no MCP support, so it cannot use this app's tools.",
    );

    const claudeRow = screen.getByRole('radio', { name: /Claude Code/ });
    expect(within(claudeRow).queryByText('No tools')).not.toBeInTheDocument();
    const zedRow = screen.getByRole('radio', { name: /Zed Agent/ });
    expect(within(zedRow).queryByText('No tools')).not.toBeInTheDocument();
  });

  it('safely no-ops Tab navigation when the popover has no focusable control at all', async () => {
    const user = userEvent.setup();
    render(
      <AgentRuntimePicker
        agents={[]}
        value={{ agentId: '' }}
        onChange={() => {}}
        executionMode="api"
        apiModeAvailable={false}
        daemonOnline={false}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Choose agent' }));
    // API mode renders no CLI inventory at all, so the agent list's own empty state is not what
    // shows here — the BYOK block's is. (`No available code agents` stays covered by the
    // local-mode empty-state test above.) The premise this test needs is unchanged: neither mode
    // button is enabled and the BYOK block contributes no control, so the popover still has zero
    // focusable descendants.
    expect(screen.getByText('Set a model in the BYOK settings before sending a message.')).toBeInTheDocument();
    expect(screen.queryByText('No available code agents')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Use Local CLI/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Use API · BYOK/ })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Rescan PATH' })).not.toBeInTheDocument();

    // Nothing in the popover is focusable, so the auto-focus effect never moves
    // focus inside it — dispatch the keydown straight on the dialog (bubbling,
    // as a real Tab press would) rather than relying on `userEvent.keyboard`,
    // which only targets `document.activeElement`. The Tab handler must return
    // without throwing on an empty control list instead of indexing into it.
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Tab' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});

describe('AgentRuntimePicker model names before the live list', () => {
  it('lists raw catalog ids by friendly name, and the bar names the chosen one the same way', async () => {
    const user = userEvent.setup();
    const claude: ChatPaneAgent = { id: 'claude', name: 'Claude Code', available: true, discoveryPending: true,
      models: [{ id: 'claude-sonnet-5-5', label: 'claude-sonnet-5-5' }, { id: 'claude-opus-5-5', label: 'claude-opus-5-5' }] };
    render(<AgentRuntimePicker agents={[claude]} value={{ agentId: 'claude', model: 'claude-sonnet-5-5' }} onChange={vi.fn()} />);
    const model = screen.getByRole('button', { name: 'Model: Claude Sonnet 5.5' });
    await user.click(model);
    const menu = screen.getByRole('menu', { name: 'Model' });
    expect(within(menu).getAllByRole('menuitemradio').map((item) => item.textContent)).toEqual(['Claude Sonnet 5.5', 'Claude Opus 5.5']);
    expect(menu).not.toHaveTextContent('Suggested models');
  });
});


it('offers only the selected model effort levels, never the advertised Default, and normalizes model changes', async () => {
  const onChange = vi.fn();
  const agent: ChatPaneAgent = { id: 'codex', name: 'Codex', available: true,
    reasoningOptions: [{ id: 'default', label: 'Default' }, { id: 'low', label: 'Low' }, { id: 'high', label: 'High' }],
    models: [{ id: 'gpt-a', label: 'Model A', reasoning: [{ id: 'high', label: 'High' }] },
      { id: 'gpt-b', label: 'Model B', reasoning: [{ id: 'low', label: 'Low' }] }],
  };
  const { rerender } = render(<AgentRuntimePicker agents={[agent]} value={{ agentId: 'codex', model: 'gpt-a', reasoning: 'high' }} onChange={onChange} />);
  await userEvent.click(screen.getByRole('button', { name: /^Reasoning:/ }));
  expect(screen.queryByRole('menuitemradio', { name: 'Default' })).not.toBeInTheDocument();
  expect(screen.getByRole('menuitemradio', { name: 'High', checked: true })).toBeInTheDocument();
  expect(screen.queryByRole('menuitemradio', { name: 'Low' })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('menuitemradio', { name: 'High' }));
  expect(onChange).toHaveBeenLastCalledWith({ agentId: 'codex', model: 'gpt-a', reasoning: 'high' });
  await userEvent.click(screen.getByRole('button', { name: /^Model:/ }));
  await userEvent.click(screen.getByRole('menuitemradio', { name: 'Model B' }));
  expect(onChange).toHaveBeenLastCalledWith({ agentId: 'codex', model: 'gpt-b', reasoning: 'low' });
  rerender(<AgentRuntimePicker agents={[{ ...agent, reasoningInModelId: { levels: [{ id: 'high', label: 'High' }] } }]} value={{ agentId: 'codex', model: 'gpt-a' }} onChange={onChange} />);
  expect(screen.queryByRole('button', { name: /^Reasoning:/ })).not.toBeInTheDocument();
});

// A saved "Default" or "Max" from before those options left the picker, or no saved value at all,
// shows the level the CLI runs at with no flag, checked in the menu.
it.each(['default', 'max', undefined])('preselects the model default level for the saved effort %j', async reasoning => {
  const levels = [{ id: 'low', label: 'Low' }, { id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }, { id: 'xhigh', label: 'XHigh' }];
  const agent: ChatPaneAgent = { id: 'codex', name: 'Codex', available: true, defaultReasoning: 'medium',
    reasoningOptions: [{ id: 'default', label: 'Default' }, ...levels, { id: 'max', label: 'Max' }],
    models: [{ id: 'gpt-a', label: 'Model A' }, { id: 'gpt-b', label: 'Model B', defaultReasoning: 'xhigh' }] };
  const value = { agentId: 'codex', model: 'gpt-a', ...(reasoning === undefined ? {} : { reasoning }) };
  const { rerender } = render(<AgentRuntimePicker agents={[agent]} value={value} onChange={vi.fn()} />);
  await userEvent.click(screen.getByRole('button', { name: 'Reasoning: Medium' }));
  const menu = within(screen.getByRole('menu', { name: 'Reasoning' }));
  expect(menu.getAllByRole('menuitemradio').map(item => item.textContent)).toEqual(['Low', 'Medium', 'High', 'XHigh']);
  expect(menu.getByRole('menuitemradio', { name: 'Medium', checked: true })).toBeInTheDocument();
  await userEvent.keyboard('{Escape}');
  rerender(<AgentRuntimePicker agents={[agent]} value={{ ...value, model: 'gpt-b' }} onChange={vi.fn()} />);
  expect(screen.getByRole('button', { name: 'Reasoning: XHigh' })).toBeInTheDocument();
});

describe('BYOK reasoning', () => {
  const reasoningOptions = [{ id: 'low', label: 'Quick' }, { id: 'high', label: 'Thorough' }];

  it('renders beside the runtime trigger and sends only the API callback', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onByokReasoningChange = vi.fn();
    const onByokModelChange = vi.fn();
    render(<AgentRuntimePicker agents={agents} value={{ agentId: 'codex' }} onChange={onChange}
      executionMode="api" apiModeAvailable onByokModelChange={onByokModelChange}
      byokRuntime={{ model: 'api-model', reasoning: { value: 'high', options: reasoningOptions } }}
      onByokReasoningChange={onByokReasoningChange} />);
    const runtime = screen.getByRole('button', { name: 'Choose agent' });
    const effort = screen.getByRole('button', { name: 'Reasoning: Thorough' });
    expect(runtime.nextElementSibling).toBe(effort);
    await user.click(effort);
    const choice = within(screen.getByRole('menu', { name: 'Reasoning' }));
    expect(choice.getByRole('menuitemradio', { name: 'Thorough', checked: true })).toHaveFocus();
    await user.click(choice.getByRole('menuitemradio', { name: 'Quick' }));
    expect(onByokReasoningChange.mock.calls).toEqual([['low']]);
    expect(onByokModelChange).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    expect(runtime).toHaveAttribute('aria-expanded', 'false');
    expect(effort).toHaveFocus();
  });

  it('shows the translated default without checking a row for stale or unset effort', () => {
    const onByokReasoningChange = vi.fn();
    const view = (value?: string) => <I18nContext.Provider value={{ locale: 'es', t: (key) => key === 'Default' ? 'Predeterminado' : key }}>
      <AgentRuntimePicker agents={agents} value={{ agentId: 'codex' }} onChange={vi.fn()} executionMode="api"
        byokRuntime={{ reasoning: { ...(value === undefined ? {} : { value }), options: reasoningOptions } }}
        onByokReasoningChange={onByokReasoningChange} />
    </I18nContext.Provider>;
    const { rerender } = render(view('removed-option'));
    fireEvent.click(screen.getByRole('button', { name: 'Reasoning: Predeterminado' }));
    const menu = within(screen.getByRole('menu', { name: 'Reasoning' }));
    expect(menu.getAllByRole('menuitemradio', { checked: false })).toHaveLength(2);
    rerender(view());
    expect(screen.getByRole('button', { name: 'Reasoning: Predeterminado' })).toHaveAttribute('aria-expanded', 'true');
    expect(menu.queryByRole('menuitemradio', { checked: true })).toBeNull();
    expect(onByokReasoningChange).not.toHaveBeenCalled();
  });

  it('requires both choices and a callback', () => {
    const props = { agents, value: { agentId: 'codex' }, onChange: vi.fn(), executionMode: 'api' as const };
    const { rerender } = render(<AgentRuntimePicker {...props} byokRuntime={{ reasoning: { options: reasoningOptions } }} />);
    expect(screen.queryByRole('button', { name: /^Reasoning:/ })).toBeNull();
    rerender(<AgentRuntimePicker {...props} byokRuntime={{ reasoning: { options: [] } }} onByokReasoningChange={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /^Reasoning:/ })).toBeNull();
  });
});
