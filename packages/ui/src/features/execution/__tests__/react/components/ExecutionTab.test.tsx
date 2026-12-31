import { act, render, screen, waitFor, within } from '../../../../../__tests__/ui-kit-render-support.js';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { AGENT_ELEMENT_ATTRIBUTE } from '@jini-ai/core/agent-handles';
import { I18nProvider } from '../../../../i18n/index.js';
import { createFakeExecutionPort } from '../../../dependencies.js';
import type { ExecutionConfig, ExecutionPort, ProviderPreset } from '@jini-ai/core/contracts/execution';
import { ExecutionTab } from '../../../react/components/ExecutionTab.js';
import { useExecutionCredential, type ExecutionCredentialEffects, type ExecutionCredentialView } from '../../../react/hooks/use-execution-credential.hooks.js';

/** Synthetic throughout — never a real credential shape anyone issues. */
const SYNTHETIC_API_KEY = `sk-test-${'0'.repeat(32)}`;

function config(overrides: Partial<ExecutionConfig> = {}): ExecutionConfig {
  return {
    mode: 'byok',
    byok: {
      protocol: 'anthropic',
      providerId: 'anthropic',
      // Long enough to be a plausible secret, and matching no prefix in `PRESETS`, so
      // `apiKeyFormatWarning` stays silent about it. A 7-character placeholder trips the
      // implausibly-short floor and puts a second `role="status"` region into every render here,
      // which is noise in a file whose subject is mode switching and connection tests.
      apiKey: SYNTHETIC_API_KEY,
      baseUrl: 'https://api.example.com',
      model: 'example-model',
    },
    localCli: { agentId: null },
    ...overrides,
  };
}

const PRESETS: ProviderPreset[] = [
  {
    id: 'anthropic',
    title: 'Anthropic',
    protocol: 'anthropic',
    baseUrl: 'https://api.example.com',
    preferredModels: ['example-model'],
    kind: 'protocol',
  },
  {
    id: 'gw',
    title: 'Example Gateway',
    protocol: 'openai',
    baseUrl: 'https://gw.example.com/v1',
    preferredModels: ['gw-model'],
    kind: 'gateway',
  },
];

describe('ExecutionTab', () => {
  it('marks the active mode and switches on click without discarding BYOK credentials', async () => {
    const onConfigChange = vi.fn();
    render(
      <ExecutionTab
        config={config()}
        onConfigChange={onConfigChange}
        port={createFakeExecutionPort()}
        presets={PRESETS}
      />,
    );
    expect(screen.getByRole('tab', { name: /API key/ })).toHaveAttribute('aria-selected', 'true');

    await userEvent.click(screen.getByRole('tab', { name: /Local CLI/ }));
    expect(onConfigChange).toHaveBeenCalledTimes(1);
    const next = onConfigChange.mock.calls[0]![0] as ExecutionConfig;
    expect(next.mode).toBe('local-cli');
    expect(next.byok.apiKey).toBe(SYNTHETIC_API_KEY);
  });

  it('opens on the API key side without saving when asked, and the first click on a side of the switch saves that mode', async () => {
    const onConfigChange = vi.fn();
    const saved = config({ mode: 'local-cli' });
    render(<ExecutionTab config={saved} onConfigChange={onConfigChange} port={createFakeExecutionPort()} presets={PRESETS} apiKeyFirst />);
    expect(screen.getByRole('tab', { name: /API key/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByLabelText(/^API key/)).toBeInTheDocument();
    expect(onConfigChange).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('tab', { name: /Local CLI/ }));
    expect(onConfigChange).toHaveBeenCalledExactlyOnceWith(saved);
    expect(screen.getByRole('tab', { name: /Local CLI/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByLabelText(/^API key/)).not.toBeInTheDocument();
  });

  it('saves API as the mode when the already highlighted API key side is clicked', async () => {
    const onConfigChange = vi.fn();
    render(<ExecutionTab config={config({ mode: 'local-cli' })} onConfigChange={onConfigChange} port={createFakeExecutionPort()} presets={PRESETS} apiKeyFirst />);
    await userEvent.click(screen.getByRole('tab', { name: /API key/ }));
    expect(onConfigChange).toHaveBeenCalledTimes(1);
    expect((onConfigChange.mock.calls[0]![0] as ExecutionConfig).mode).toBe('byok');
  });

  it('tells the host about a click on the mode switch, but not about a provider change on the API key side', async () => {
    const onConfigChange = vi.fn();
    const onModeSwitchClick = vi.fn();
    render(<ExecutionTab config={config({ mode: 'local-cli' })} onConfigChange={onConfigChange} onModeSwitchClick={onModeSwitchClick} port={createFakeExecutionPort()} presets={PRESETS} apiKeyFirst />);

    await userEvent.click(screen.getByRole('tab', { name: /Example Gateway/ }));
    // The provider change reaches the host with the saved Local CLI mode, the same as a click on that side would.
    expect((onConfigChange.mock.calls[0]![0] as ExecutionConfig).mode).toBe('local-cli');
    expect(onModeSwitchClick).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('tab', { name: /Local CLI/ }));
    expect(onModeSwitchClick).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('tab', { name: /API key/ }));
    expect(onModeSwitchClick).toHaveBeenCalledTimes(2);
  });

  it('opens on the saved mode without the prop, and keeps the API key side when a host drops the prop again', () => {
    const props = { config: config({ mode: 'local-cli' }), onConfigChange: vi.fn(), port: createFakeExecutionPort(), presets: PRESETS };
    const { rerender } = render(<ExecutionTab {...props} />);
    expect(screen.getByRole('tab', { name: /Local CLI/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByLabelText(/^API key/)).not.toBeInTheDocument();

    rerender(<ExecutionTab {...props} apiKeyFirst />);
    expect(screen.getByLabelText(/^API key/)).toBeInTheDocument();
    rerender(<ExecutionTab {...props} apiKeyFirst={false} />);
    expect(screen.getByLabelText(/^API key/)).toBeInTheDocument();
    expect(props.onConfigChange).not.toHaveBeenCalled();
  });

  it('names the key tab as the host asks and leaves the key field label alone', () => {
    render(
      <ExecutionTab config={config()} onConfigChange={vi.fn()} port={createFakeExecutionPort()} byokTabLabel="Cloud model" />,
    );
    expect(screen.getByRole('tab', { name: /Cloud model/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('tab', { name: /API key/ })).toBeNull();
    expect(screen.getByLabelText(/^API key/)).toBeInTheDocument();
  });

  it('renders protocol and gateway chip rows and adopts a preset on select', async () => {
    const onConfigChange = vi.fn();
    render(
      <ExecutionTab
        config={config()}
        onConfigChange={onConfigChange}
        port={createFakeExecutionPort()}
        presets={PRESETS}
      />,
    );
    expect(screen.getByRole('tablist', { name: 'Protocols' })).toBeInTheDocument();
    expect(screen.getByRole('tablist', { name: 'Gateways' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('tab', { name: /Example Gateway/ }));
    const next = onConfigChange.mock.calls[0]![0] as ExecutionConfig;
    expect(next.byok).toMatchObject({
      providerId: 'gw',
      protocol: 'openai',
      baseUrl: 'https://gw.example.com/v1',
      // A preferred model is a suggestion until the owner picks or live discovery returns.
      model: '',
    });
  });

  it.each(['disabled', 'no port method', 'unapproved endpoint', 'saved model'] as const)(
    'uses the preferred model only for an empty preset when live discovery is unavailable (%s)',
    async (scenario) => {
      const port = createFakeExecutionPort();
      if (scenario === 'no port method') delete port.listModels;
      const previous = config();
      if (scenario === 'unapproved endpoint' || scenario === 'saved model') {
        previous.byok.savedByProviderId = {
          gw: {
            apiKey: '',
            baseUrl: 'https://restored.example.com/v1',
            model: scenario === 'saved model' ? 'operator-picked' : '',
          },
        };
      }
      const onConfigChange = vi.fn();
      render(
        <ExecutionTab config={previous} onConfigChange={onConfigChange} port={port}
          presets={PRESETS} canDiscoverModels={scenario !== 'disabled'} />,
      );

      await userEvent.click(screen.getByRole('tab', { name: /Example Gateway/ }));
      expect(onConfigChange).toHaveBeenCalledTimes(1);
      expect(onConfigChange.mock.calls[0]![0].byok).toMatchObject({
        providerId: 'gw',
        model: scenario === 'saved model' ? 'operator-picked' : 'gw-model',
      });
    },
  );

  it('forwards apiKeyFooter/apiKeyStoredExternally/apiKeyPlaceholder to the internal ByokProviderForm', () => {
    render(
      <ExecutionTab
        config={config({ byok: { ...config().byok, apiKey: '' } })}
        onConfigChange={() => {}}
        port={createFakeExecutionPort()}
        presets={PRESETS}
        apiKeyFooter={<div data-testid="host-footer">Save key</div>}
        apiKeyStoredExternally
        apiKeyPlaceholder="••••abcd"
      />,
    );
    // The footer slot renders where the host put it.
    expect(screen.getByTestId('host-footer')).toBeInTheDocument();
    // `apiKeyStoredExternally` keeps the empty key field out of the "missing required field"
    // state — "Test connection" must not be permanently disabled next to a stored credential.
    expect(screen.getByRole('button', { name: 'Test connection' })).toBeEnabled();
    // The masked placeholder shows which key is stored, without ever pre-filling a value.
    const keyInput = screen.getByPlaceholderText('••••abcd') as HTMLInputElement;
    expect(keyInput.value).toBe('');
  });

  it('renders nothing extra when the footer/stored-key props are omitted, matching every existing caller', () => {
    render(
      <ExecutionTab
        config={config()}
        onConfigChange={() => {}}
        port={createFakeExecutionPort()}
        presets={PRESETS}
      />,
    );
    expect(screen.queryByTestId('host-footer')).not.toBeInTheDocument();
  });

  it('disables Local CLI with the host-supplied reason when it is unavailable', () => {
    render(
      <ExecutionTab
        config={config()}
        onConfigChange={() => {}}
        port={createFakeExecutionPort()}
        presets={PRESETS}
        localCliUnavailableReason="Not available on this deployment"
      />,
    );
    const localCli = screen.getByRole('tab', { name: /Local CLI/ });
    expect(localCli).toBeDisabled();
    expect(screen.getByText('Not available on this deployment')).toBeInTheDocument();
  });

  it('lists detected local agents, installed first', async () => {
    render(
      <ExecutionTab
        config={config({ mode: 'local-cli' })}
        onConfigChange={() => {}}
        port={createFakeExecutionPort()}
        presets={PRESETS}
      />,
    );
    await waitFor(() => expect(screen.getByText('Example Agent CLI')).toBeInTheDocument());
    expect(screen.getAllByTestId(/^jini-agent-card-/)).toHaveLength(1);
    expect(screen.queryByText('Another Agent CLI')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show 1 not installed' }));
    const cards = screen
      .getAllByTestId(/^jini-agent-card-/)
      .map((card) => card.textContent ?? '');
    expect(cards[0]).toContain('Example Agent CLI');
    expect(cards[1]).toContain('Another Agent CLI');
    expect(screen.getByText('Not installed')).toBeInTheDocument();
  });

  it('renders the vendor tagline, version, and badges on an agent card', async () => {
    render(
      <ExecutionTab
        config={config({ mode: 'local-cli' })}
        onConfigChange={() => {}}
        port={createFakeExecutionPort()}
        presets={PRESETS}
      />,
    );
    await waitFor(() => expect(screen.getByText('Example Agent CLI')).toBeInTheDocument());
    expect(screen.getByText('Example vendor CLI')).toBeInTheDocument();
    expect(screen.getByText('1.4.0')).toBeInTheDocument();
    expect(screen.getByText('Official')).toBeInTheDocument();
  });

  it('says authentication is required rather than reporting a version', async () => {
    render(
      <ExecutionTab
        config={config({ mode: 'local-cli' })}
        onConfigChange={() => {}}
        port={createFakeExecutionPort({
          agents: [
            {
              id: 'agent-a',
              label: 'Example Agent CLI',
              installed: true,
              version: '1.4.0',
              authStatus: 'missing',
              authMessage: 'Run `agent-a login` first.',
            },
          ],
        })}
        presets={PRESETS}
      />,
    );
    await waitFor(() => expect(screen.getByText('Authentication required')).toBeInTheDocument());
    expect(screen.queryByText('1.4.0')).not.toBeInTheDocument();
    expect(screen.getByTitle('Run `agent-a login` first.')).toBeInTheDocument();
  });

  it('selects an agent and records a per-agent model pick', async () => {
    const onConfigChange = vi.fn();
    const base = config({ mode: 'local-cli' });
    const { rerender } = render(
      <ExecutionTab
        config={base}
        onConfigChange={onConfigChange}
        port={createFakeExecutionPort()}
        presets={PRESETS}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('jini-agent-select-agent-a')).toBeEnabled());
    await userEvent.click(screen.getByTestId('jini-agent-select-agent-a'));
    expect(onConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({ localCli: { agentId: 'agent-a' } }),
    );

    const selected = { ...base, localCli: { agentId: 'agent-a' } };
    rerender(
      <ExecutionTab
        config={selected}
        onConfigChange={onConfigChange}
        port={createFakeExecutionPort()}
        presets={PRESETS}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('jini-agent-model-agent-a')).toBeInTheDocument());
    await userEvent.click(within(screen.getByTestId('jini-agent-model-agent-a')).getByRole('combobox'));
    await userEvent.click(screen.getByText('Example Small'));
    expect(onConfigChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        localCli: { agentId: 'agent-a', modelByAgentId: { 'agent-a': 'example-model-small' } },
      }),
    );
  });

  it('wires reasoning picks and CLI env-field edits all the way through onConfigChange', async () => {
    const onConfigChange = vi.fn();
    render(
      <ExecutionTab
        config={{ ...config({ mode: 'local-cli' }), localCli: { agentId: 'agent-a' } }}
        onConfigChange={onConfigChange}
        port={createFakeExecutionPort({
          agents: [
            {
              id: 'agent-a',
              label: 'Example Agent CLI',
              installed: true,
              models: [{ id: 'm1', label: 'Model One' }],
              reasoningOptions: [
                { id: 'low', label: 'Low' },
                { id: 'high', label: 'High' },
              ],
            },
          ],
        })}
        presets={PRESETS}
        cliEnvFields={[{ agentId: 'agent-a', envKey: 'AGENT_A_BASE_URL', label: 'Base URL' }]}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('jini-agent-reasoning-agent-a')).toBeInTheDocument());

    await userEvent.selectOptions(screen.getByTestId('jini-agent-reasoning-agent-a'), 'high');
    expect(onConfigChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        localCli: expect.objectContaining({ reasoningByAgentId: { 'agent-a': 'high' } }),
      }),
    );

    const envInput = screen.getByTestId('jini-agent-cli-env-agent-a-AGENT_A_BASE_URL');
    await userEvent.type(envInput, 'x');
    expect(onConfigChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        localCli: expect.objectContaining({ envByAgentId: { 'agent-a': { AGENT_A_BASE_URL: 'x' } } }),
      }),
    );
  });

  it('defaults cliEnvFields to the package starter catalog when the host supplies none', async () => {
    render(
      <ExecutionTab
        config={{ ...config({ mode: 'local-cli' }), localCli: { agentId: 'claude' } }}
        onConfigChange={() => {}}
        port={createFakeExecutionPort({
          agents: [{ id: 'claude', label: 'Claude Code', installed: true }],
        })}
        presets={PRESETS}
      />,
    );
    // `claude` is in this package's DEFAULT_AGENT_CLI_ENV_FIELDS catalog —
    // its env-fields disclosure should render without the host passing a
    // `cliEnvFields` prop at all.
    await waitFor(() => expect(screen.getByTestId('jini-agent-cli-env-claude')).toBeInTheDocument());
  });

  it('reports a per-agent test failure that could not run at all', async () => {
    render(
      <ExecutionTab
        config={{ ...config({ mode: 'local-cli' }), localCli: { agentId: 'agent-a' } }}
        onConfigChange={() => {}}
        port={createFakeExecutionPort({ agentTestError: 'spawn agent-a ENOENT' })}
        presets={PRESETS}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('jini-agent-test-agent-a')).toBeInTheDocument());
    await userEvent.click(screen.getByTestId('jini-agent-test-agent-a'));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('spawn agent-a ENOENT'),
    );
  });

  it('keeps a saved model pick selectable after it leaves the reported list', async () => {
    render(
      <ExecutionTab
        config={{
          ...config({ mode: 'local-cli' }),
          localCli: { agentId: 'agent-a', modelByAgentId: { 'agent-a': 'retired-model' } },
        }}
        onConfigChange={() => {}}
        port={createFakeExecutionPort()}
        presets={PRESETS}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('jini-agent-model-agent-a')).toBeInTheDocument());
    // A value that isn't in the reported model list automatically routes to
    // the free-text "custom model" input (see `shouldShowCustomModelInput`)
    // rather than being silently dropped or snapped to the first option —
    // either of which would change what runs without the operator touching
    // anything.
    expect(screen.getByTestId('jini-agent-model-custom-agent-a')).toHaveValue('retired-model');
  });

  it('reports a successful connection test through the port', async () => {
    render(
      <ExecutionTab
        config={config()}
        onConfigChange={() => {}}
        port={createFakeExecutionPort()}
        presets={PRESETS}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Connection succeeded'));
  });

  it('surfaces a failed connection test as an alert', async () => {
    render(
      <ExecutionTab
        config={config()}
        onConfigChange={() => {}}
        port={createFakeExecutionPort({ testResult: { ok: false, message: 'Unauthorized' } })}
        presets={PRESETS}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Unauthorized'));
  });

  it('blocks the connection test while a required field is missing', () => {
    render(
      <ExecutionTab
        config={config({ byok: { ...config().byok, apiKey: '' } })}
        onConfigChange={() => {}}
        port={createFakeExecutionPort()}
        presets={PRESETS}
      />,
    );
    expect(screen.getByRole('button', { name: 'Test connection' })).toBeDisabled();
  });

  it('discovers models on mount and offers them in the model picker', async () => {
    // Asserted through the picker rather than through `<datalist><option>` because a live
    // discovery result now renders `SearchableModelSelect`, not a text field with autocomplete —
    // the datalist was invisible until the operator typed, so a successful 40-model discovery
    // showed an empty box. Same intent as before ("the discovered models are offered"); the
    // previous assertion had simply pinned the mechanism.
    const user = userEvent.setup();
    render(
      <ExecutionTab
        config={config()}
        onConfigChange={() => {}}
        port={createFakeExecutionPort({ models: ['claude-opus-4-5', 'claude-haiku-4-5'] })}
        presets={PRESETS}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('jini-byok-model-select')).toBeInTheDocument());
    await user.click(screen.getByTestId('jini-byok-model-select'));
    const offered = screen.getAllByRole('option').map((o) => o.textContent);
    expect(offered).toContain('claude-opus-4-5');
    expect(offered).toContain('claude-haiku-4-5');
  });

  it('re-discovers models when Test Connection is clicked, so a stale discovery failure does not outlive a key the operator just confirmed works', async () => {
    // Reproduces the reported bug: discovery ran once (e.g. before a key was
    // ever saved for this preset) and failed; nothing besides protocol/
    // baseUrl/providerId changing re-triggers the mount effect, so without
    // this the error would sit on screen forever even after Test Connection
    // goes green with the very same config.
    const port = createFakeExecutionPort({ models: ['example-model-large'] });
    const listModelsSpy = vi.spyOn(port, 'listModels');
    render(
      <ExecutionTab config={config()} onConfigChange={() => {}} port={port} presets={PRESETS} />,
    );
    await waitFor(() => expect(listModelsSpy).toHaveBeenCalledTimes(1));

    await userEvent.click(screen.getByRole('button', { name: 'Test connection' }));

    await waitFor(() => expect(listModelsSpy).toHaveBeenCalledTimes(2));
    expect(listModelsSpy).toHaveBeenLastCalledWith(config().byok);
  });

  it('surfaces a model-discovery failure as a non-blocking inline hint, and the field stays usable with the preset\'s suggestions', async () => {
    render(
      <ExecutionTab
        config={config()}
        onConfigChange={() => {}}
        port={createFakeExecutionPort({ modelsError: 'invalid API key' })}
        presets={PRESETS}
      />,
    );
    // Surfaced (§3.3): a rendering path exists and actually renders.
    await waitFor(() => expect(screen.getByText(/Could not load live models: invalid API key/)).toBeInTheDocument());
    // Non-blocking (§3.2): the Model input is not disabled, and — because live
    // discovery failed — the preset's own static suggestion is still offered.
    const modelInput = screen.getByDisplayValue('example-model');
    expect(modelInput).not.toBeDisabled();
    expect(document.querySelector('option[value="example-model"]')).not.toBeNull();
  });

  it('renders translated copy when mounted under an I18nProvider with a matching dictionary', () => {
    render(
      <I18nProvider
        dictionaries={{ fr: { 'Local CLI': 'CLI locale', 'API key': 'Clés perso', Protocols: 'Protocoles' } }}
        initialLocale="fr"
      >
        <ExecutionTab
          config={config()}
          onConfigChange={() => {}}
          port={createFakeExecutionPort()}
          presets={PRESETS}
        />
      </I18nProvider>,
    );
    expect(screen.getByText('CLI locale')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Clés perso/ })).toBeInTheDocument();
    expect(screen.getByText('Protocoles')).toBeInTheDocument();
  });
});

describe('ExecutionTab — model provenance', () => {
  it('makes no provenance claim when the host did not report one', async () => {
    render(
      <ExecutionTab
        config={{ ...config({ mode: 'local-cli' }), localCli: { agentId: 'agent-a' } }}
        onConfigChange={() => {}}
        port={createFakeExecutionPort({
          agents: [
            {
              id: 'agent-a',
              label: 'Example Agent CLI',
              installed: true,
              // No `modelsSource` — the host simply did not say.
              models: [{ id: 'm1', label: 'Model One' }],
            },
          ],
        })}
        presets={PRESETS}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('jini-agent-model-agent-a')).toBeInTheDocument());
    // Calling an unlabelled list "Built-in list" told the operator to Rescan to
    // fix a staleness problem they may not have.
    expect(screen.queryByText('Built-in list')).not.toBeInTheDocument();
    expect(screen.queryByText('Live from CLI')).not.toBeInTheDocument();
    expect(
      screen.queryByText('Showing built-in defaults. Click Rescan to pull live models from the CLI.'),
    ).not.toBeInTheDocument();
  });
});

describe('ExecutionTab — agentHandle', () => {
  it('publishes no data-agent-* markup when omitted — additive by default', () => {
    const { container } = render(
      <ExecutionTab config={config()} onConfigChange={() => {}} port={createFakeExecutionPort()} presets={PRESETS} />,
    );
    expect(container.querySelectorAll(`[${AGENT_ELEMENT_ATTRIBUTE}]`)).toHaveLength(0);
  });

  it('derives the mode switch, provider chips, and the nested BYOK card all from the one base', () => {
    render(
      <ExecutionTab
        config={config()}
        onConfigChange={() => {}}
        port={createFakeExecutionPort()}
        presets={PRESETS}
        agentHandle="settings-execution"
      />,
    );
    expect(screen.getByRole('tab', { name: /Local CLI/ })).toHaveAttribute(AGENT_ELEMENT_ATTRIBUTE, 'settings-execution-mode-local-cli');
    expect(screen.getByRole('tab', { name: /API key/ })).toHaveAttribute(AGENT_ELEMENT_ATTRIBUTE, 'settings-execution-mode-byok');
    expect(screen.getByRole('tab', { name: /Anthropic/ })).toHaveAttribute(AGENT_ELEMENT_ATTRIBUTE, 'settings-execution-protocol-anthropic');
    // The BYOK card is a distinct nested component with its own sub-handle namespace
    // (`settings-execution-byok-*`) — proving the chain wires through, not just the top level.
    expect(screen.getByRole('textbox', { name: /^Base URL/ })).toHaveAttribute(AGENT_ELEMENT_ATTRIBUTE, 'settings-execution-byok-base-url');
    for (const secretControl of [screen.getByDisplayValue(SYNTHETIC_API_KEY), screen.getByRole('button', { name: 'Show API key' })]) {
      expect(secretControl).toHaveAttribute('data-agent-private', '');
      expect(secretControl.getAttributeNames().filter(name => name.startsWith('data-agent-'))).toEqual(['data-agent-private']);
    }
  });
});

describe('ExecutionTab — extraTab', () => {
  const extraTab = { title: 'Extras', meta: 'Things the host adds', content: <div data-testid="extra-content">Host content</div> };
  const baseProps = () => ({ onConfigChange: vi.fn(), port: createFakeExecutionPort(), presets: PRESETS });

  it('has the two segments it always had when the host gives no extra tab', () => {
    render(<ExecutionTab config={config()} {...baseProps()} />);
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'Local CLIUse a code-agent CLI',
      'API keyUse your own API credentials',
    ]);
    expect(document.querySelector('.jini-seg-control')).toHaveStyle({ '--seg-cols': '2' });
  });

  it('adds a third segment after the two, with the host\'s own title and caption', () => {
    render(<ExecutionTab config={config()} {...baseProps()} extraTab={extraTab} />);
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'Local CLIUse a code-agent CLI',
      'API keyUse your own API credentials',
      'ExtrasThings the host adds',
    ]);
    expect(document.querySelector('.jini-seg-control')).toHaveStyle({ '--seg-cols': '3' });
    expect(screen.queryByTestId('extra-content')).not.toBeInTheDocument();
  });

  it('shows the host content on a click and saves nothing, then goes back to each side as usual', async () => {
    const props = baseProps();
    const onModeSwitchClick = vi.fn();
    render(<ExecutionTab config={config({ mode: 'local-cli' })} {...props} onModeSwitchClick={onModeSwitchClick} extraTab={extraTab} />);

    await userEvent.click(screen.getByRole('tab', { name: /Extras/ }));
    expect(screen.getByTestId('extra-content')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Extras/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: /Local CLI/ })).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('tab', { name: /API key/ })).toHaveAttribute('aria-selected', 'false');
    expect(screen.queryByLabelText(/^API key/)).not.toBeInTheDocument();
    expect(props.onConfigChange).not.toHaveBeenCalled();
    expect(onModeSwitchClick).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('tab', { name: /API key/ }));
    expect(screen.queryByTestId('extra-content')).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^API key/)).toBeInTheDocument();
    expect(onModeSwitchClick).toHaveBeenCalledTimes(1);
    expect((props.onConfigChange.mock.calls[0]![0] as ExecutionConfig).mode).toBe('byok');

    await userEvent.click(screen.getByRole('tab', { name: /Extras/ }));
    await userEvent.click(screen.getByRole('tab', { name: /Local CLI/ }));
    expect(screen.queryByTestId('extra-content')).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Local CLI/ })).toHaveAttribute('aria-selected', 'true');
    expect(onModeSwitchClick).toHaveBeenCalledTimes(2);
    expect((props.onConfigChange.mock.calls[1]![0] as ExecutionConfig).mode).toBe('local-cli');
  });

  it('keeps showing the host content when the host renders again with the same saved config', async () => {
    const saved = config({ mode: 'byok' });
    const props = baseProps();
    const { rerender } = render(<ExecutionTab config={saved} {...props} extraTab={extraTab} />);
    await userEvent.click(screen.getByRole('tab', { name: /Extras/ }));
    rerender(<ExecutionTab config={saved} {...props} extraTab={extraTab} />);
    expect(screen.getByTestId('extra-content')).toBeInTheDocument();
    expect(props.onConfigChange).not.toHaveBeenCalled();
  });

  it('stays reachable while Local CLI is unavailable', async () => {
    const props = baseProps();
    render(<ExecutionTab config={config()} {...props} localCliUnavailableReason="Not available on this deployment" extraTab={extraTab} />);
    expect(screen.getByRole('tab', { name: /Local CLI/ })).toBeDisabled();
    const extra = screen.getByRole('tab', { name: /Extras/ });
    expect(extra).toBeEnabled();
    expect(extra).toHaveTextContent('Things the host adds');

    await userEvent.click(extra);
    expect(screen.getByTestId('extra-content')).toBeInTheDocument();
    expect(props.onConfigChange).not.toHaveBeenCalled();
  });

  it('works together with apiKeyFirst: the key side shows first, the extra tab on a click, and neither saves', async () => {
    const props = baseProps();
    render(<ExecutionTab config={config({ mode: 'local-cli' })} {...props} apiKeyFirst extraTab={extraTab} />);
    expect(screen.getByRole('tab', { name: /API key/ })).toHaveAttribute('aria-selected', 'true');

    await userEvent.click(screen.getByRole('tab', { name: /Extras/ }));
    expect(screen.getByTestId('extra-content')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /API key/ })).toHaveAttribute('aria-selected', 'false');
    expect(props.onConfigChange).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('tab', { name: /Local CLI/ }));
    expect(screen.getByRole('tab', { name: /Local CLI/ })).toHaveAttribute('aria-selected', 'true');
    expect(props.onConfigChange).toHaveBeenCalledExactlyOnceWith(config({ mode: 'local-cli' }));
  });

  it('falls back to the saved mode when the host drops the extra tab while it is shown', async () => {
    const props = baseProps();
    const { rerender } = render(<ExecutionTab config={config()} {...props} extraTab={extraTab} />);
    await userEvent.click(screen.getByRole('tab', { name: /Extras/ }));
    rerender(<ExecutionTab config={config()} {...props} />);
    expect(screen.getAllByRole('tab')).toHaveLength(2);
    expect(screen.getByRole('tab', { name: /API key/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByLabelText(/^API key/)).toBeInTheDocument();
  });

  it('publishes an agent handle for the extra segment from the same base as the two modes', () => {
    render(<ExecutionTab config={config()} {...baseProps()} extraTab={extraTab} agentHandle="settings-execution" />);
    expect(screen.getByRole('tab', { name: /Extras/ })).toHaveAttribute(AGENT_ELEMENT_ATTRIBUTE, 'settings-execution-mode-extra');
  });
});

describe('ExecutionTab — localCliFooter', () => {
  const footer = <p data-testid="cli-footer">Process controls</p>;
  const extraTab = { title: 'Extras', meta: 'Things the host adds', content: <div data-testid="extra-content">Host content</div> };
  const baseProps = () => ({ onConfigChange: vi.fn(), port: createFakeExecutionPort(), presets: PRESETS });

  it('shows on the Local CLI side, and only there, whichever mode is saved', async () => {
    render(<ExecutionTab config={config({ mode: 'local-cli' })} {...baseProps()} localCliFooter={footer} extraTab={extraTab} />);
    expect(screen.getByTestId('cli-footer')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('tab', { name: /Extras/ }));
    expect(screen.getByTestId('extra-content')).toBeInTheDocument();
    expect(screen.queryByTestId('cli-footer')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('tab', { name: /API key/ }));
    expect(screen.queryByTestId('cli-footer')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('tab', { name: /Local CLI/ }));
    expect(screen.getByTestId('cli-footer')).toBeInTheDocument();
  });

  it('is absent on the API key side of a saved API key mode', () => {
    render(<ExecutionTab config={config({ mode: 'byok' })} {...baseProps()} localCliFooter={footer} />);
    expect(screen.queryByTestId('cli-footer')).not.toBeInTheDocument();
  });

  it('is absent while apiKeyFirst holds the API key side open over a saved Local CLI mode', async () => {
    render(<ExecutionTab config={config({ mode: 'local-cli' })} {...baseProps()} apiKeyFirst localCliFooter={footer} />);
    expect(screen.queryByTestId('cli-footer')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: /Local CLI/ }));
    expect(screen.getByTestId('cli-footer')).toBeInTheDocument();
  });

  it('adds nothing to the Local CLI side when the host gives no footer', () => {
    render(<ExecutionTab config={config({ mode: 'local-cli' })} {...baseProps()} />);
    expect(screen.getByRole('tab', { name: /Local CLI/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByTestId('cli-footer')).not.toBeInTheDocument();
  });
});

/**
 * Host-gated discovery. Reported in a host (2026-09-13): the host's server held a key saved for
 * one endpoint, the operator picked another provider, and the endpoint-change discovery below asked the
 * host to probe the new endpoint with that stored key. The host's server refused, and its refusal text,
 * written for API callers, rendered raw under the Model field.
 *
 * `canDiscoverModels` lets a host say discovery has nothing it may send right now; `describeProbeError`
 * lets it word a probe failure it recognises.
 */
describe('ExecutionTab — canDiscoverModels and describeProbeError', () => {
  const RAW_REFUSAL =
    "the stored credential is saved for 'https://a.example.com' and cannot be probed against 'https://b.example.com' — save the new endpoint first, or supply an apiKey for it in this request";
  const PLAIN = 'Your saved key is for a different provider. Paste a key for this one.';
  const describeRefusal = (error: unknown) =>
    error instanceof Error && error.message === RAW_REFUSAL ? PLAIN : String(error);

  function emptyKey(): ExecutionConfig {
    return config({ byok: { ...config().byok, apiKey: '' } });
  }

  /** A port whose `listModels` settles only when the test resolves it. */
  function pendingModelsPort() {
    const pending: Array<(models: readonly string[]) => void> = [];
    const port: ExecutionPort = {
      ...createFakeExecutionPort(),
      listModels: vi.fn(
        () =>
          new Promise<readonly string[]>((resolve) => {
            pending.push(resolve);
          }),
      ),
    };
    return { port, pending };
  }

  it.each([
    ['missing', true, 0],
    ['saved', true, 1],
    ['failed', true, 1],
    ['missing', false, 1],
  ] as const)('waits for a %s credential read before discovering (requires key: %s)', async (outcome, requiresApiKey, requestCount) => {
    let finishRead!: () => void;
    const read = new Promise<ExecutionCredentialView>((resolve, reject) => {
      finishRead = () => {
        if (outcome === 'failed') reject(new Error('Credential read failed'));
        else resolve({ isSet: outcome === 'saved', masked: null, baseUrl: null });
      };
    });
    const credentialPort = {
      loadAdminExecutionCredential: () => read,
      saveAdminExecutionCredential: async () => { throw new Error('Unexpected save'); },
    };
    const effects: ExecutionCredentialEffects<ExecutionCredentialView> = {
      namespace: 'execution', refreshPort: { publish: () => {}, subscribe: () => () => {} },
      readLegacyCredential: () => null, clearLegacyCredential: () => {}, describeError: ({ fallback }) => fallback,
      hasTypedKey: ({ apiKey }) => Boolean(apiKey.trim()), hasUsableKey: ({ stored }) => stored?.isSet === true,
      storedKeyIsForOtherEndpoint: () => false, storedKeyBlocksProbe: () => false, credentialHint: () => undefined,
    };
    const port = createFakeExecutionPort();
    const requests = vi.spyOn(port, 'listModels');
    const current = emptyKey();
    const presets = [{ ...PRESETS[0]!, requiresApiKey }];
    function Harness() {
      const credential = useExecutionCredential({ byok: current.byok, onByokChange: () => {}, port: credentialPort, effects });
      return <ExecutionTab config={current} onConfigChange={() => {}} port={port} presets={presets}
        canDiscoverModels={credential.canDiscoverModels} credentialRead={credential.credentialRead} />;
    }

    render(<Harness />);
    expect(requests).not.toHaveBeenCalled();
    await act(async () => { finishRead(); });
    expect(requests).toHaveBeenCalledTimes(requestCount);
  });

  it('lists models by itself for a host that forwards only canDiscoverModels from the credential hook', async () => {
    let finishRead!: () => void;
    const read = new Promise<ExecutionCredentialView>((resolve) => {
      finishRead = () => resolve({ isSet: true, masked: null, baseUrl: null });
    });
    const credentialPort = {
      loadAdminExecutionCredential: () => read,
      saveAdminExecutionCredential: async () => { throw new Error('Unexpected save'); },
    };
    const effects: ExecutionCredentialEffects<ExecutionCredentialView> = {
      namespace: 'execution', refreshPort: { publish: () => {}, subscribe: () => () => {} },
      readLegacyCredential: () => null, clearLegacyCredential: () => {}, describeError: ({ fallback }) => fallback,
      hasTypedKey: ({ apiKey }) => Boolean(apiKey.trim()), hasUsableKey: ({ stored }) => stored?.isSet === true,
      storedKeyIsForOtherEndpoint: () => false, storedKeyBlocksProbe: () => false, credentialHint: () => undefined,
    };
    const port = createFakeExecutionPort();
    const requests = vi.spyOn(port, 'listModels');
    const current = emptyKey();
    function Harness() {
      const credential = useExecutionCredential({ byok: current.byok, onByokChange: () => {}, port: credentialPort, effects });
      return <ExecutionTab config={current} onConfigChange={() => {}} port={port} presets={PRESETS}
        canDiscoverModels={credential.canDiscoverModels} />;
    }

    render(<Harness />);
    await act(async () => { finishRead(); });
    expect(requests).toHaveBeenCalledTimes(1);
  });

  it('does not discover on mount when the host says it cannot, and shows no error', async () => {
    const port = createFakeExecutionPort({ modelsError: RAW_REFUSAL });
    const listModels = vi.spyOn(port, 'listModels');
    render(
      <ExecutionTab config={emptyKey()} onConfigChange={() => {}} port={port} presets={PRESETS} canDiscoverModels={false} />,
    );

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(listModels).not.toHaveBeenCalled();
    expect(screen.queryByText(/Could not load live models/)).not.toBeInTheDocument();
  });

  it("drops the previous provider's live models when the new endpoint cannot be discovered", async () => {
    const port = createFakeExecutionPort({ models: ['provider-a-model'] });
    const listModels = vi.spyOn(port, 'listModels');
    const { rerender } = render(
      <ExecutionTab config={emptyKey()} onConfigChange={() => {}} port={port} presets={PRESETS} apiKeyStoredExternally />,
    );
    await waitFor(() => expect(screen.getByTestId('jini-byok-model-select')).toBeInTheDocument());

    const gateway: ExecutionConfig = {
      ...emptyKey(),
      byok: { ...emptyKey().byok, providerId: 'gw', protocol: 'openai', baseUrl: 'https://gw.example.com/v1', model: 'gw-model' },
    };
    rerender(
      <ExecutionTab config={gateway} onConfigChange={() => {}} port={port} presets={PRESETS} canDiscoverModels={false} />,
    );

    await waitFor(() => expect(screen.queryByTestId('jini-byok-model-select')).not.toBeInTheDocument());
    expect(listModels).toHaveBeenCalledTimes(1);
  });

  it('discards a discovery still in flight when the host learns it cannot run', async () => {
    const { port, pending } = pendingModelsPort();
    const { rerender } = render(
      <ExecutionTab config={emptyKey()} onConfigChange={() => {}} port={port} presets={PRESETS} />,
    );
    await waitFor(() => expect(pending).toHaveLength(1));

    rerender(
      <ExecutionTab config={emptyKey()} onConfigChange={() => {}} port={port} presets={PRESETS} canDiscoverModels={false} />,
    );
    await act(async () => {
      pending[0]!(['late-model']);
    });

    expect(screen.queryByTestId('jini-byok-model-select')).not.toBeInTheDocument();
    expect(port.listModels).toHaveBeenCalledTimes(1);
  });

  it('never discovers just because the host flips canDiscoverModels to true', async () => {
    // A host flips it when its stored key is re-pointed at the selected endpoint. Probing on that flip
    // alone would send the stored key to the new endpoint without the operator asking for it.
    const port = createFakeExecutionPort();
    const listModels = vi.spyOn(port, 'listModels');
    const { rerender } = render(
      <ExecutionTab config={emptyKey()} onConfigChange={() => {}} port={port} presets={PRESETS} canDiscoverModels={false} />,
    );
    rerender(<ExecutionTab config={emptyKey()} onConfigChange={() => {}} port={port} presets={PRESETS} canDiscoverModels />);

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(listModels).not.toHaveBeenCalled();
  });

  it('discovers once a key is typed, with that key, at the selected endpoint', async () => {
    const port = createFakeExecutionPort();
    const listModels = vi.spyOn(port, 'listModels');
    const { rerender } = render(
      <ExecutionTab config={emptyKey()} onConfigChange={() => {}} port={port} presets={PRESETS} canDiscoverModels={false} />,
    );
    rerender(<ExecutionTab config={config()} onConfigChange={() => {}} port={port} presets={PRESETS} canDiscoverModels />);

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(listModels).toHaveBeenCalledTimes(1);
    expect(listModels).toHaveBeenLastCalledWith(config().byok);
  });

  it('Test connection leaves discovery alone while the host says it cannot run', async () => {
    const port = createFakeExecutionPort();
    const listModels = vi.spyOn(port, 'listModels');
    const testConnection = vi.spyOn(port, 'testConnection');
    render(<ExecutionTab config={config()} onConfigChange={() => {}} port={port} presets={PRESETS} canDiscoverModels={false} />);

    await userEvent.click(screen.getByRole('button', { name: 'Test connection' }));

    await waitFor(() => expect(testConnection).toHaveBeenCalledTimes(1));
    expect(listModels).not.toHaveBeenCalled();
  });

  it("shows the host's wording for a rejected discovery, never the raw refusal", async () => {
    render(
      <ExecutionTab
        config={emptyKey()}
        onConfigChange={() => {}}
        port={createFakeExecutionPort({ modelsError: RAW_REFUSAL })}
        presets={PRESETS}
        apiKeyStoredExternally
        describeProbeError={describeRefusal}
      />,
    );

    await waitFor(() => expect(screen.getByText(`Could not load live models: ${PLAIN}`)).toBeInTheDocument());
    expect(screen.queryByText(/save the new endpoint first/)).not.toBeInTheDocument();
  });

  it("shows the host's wording for a Test connection that could not run", async () => {
    const port: ExecutionPort = {
      ...createFakeExecutionPort(),
      testConnection: () => Promise.reject(new Error(RAW_REFUSAL)),
    };
    render(
      <ExecutionTab
        config={config()}
        onConfigChange={() => {}}
        port={port}
        presets={PRESETS}
        describeProbeError={describeRefusal}
      />,
    );

    await userEvent.click(screen.getByRole('button', { name: 'Test connection' }));

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(PLAIN));
    expect(screen.getByRole('alert')).not.toHaveTextContent('save the new endpoint first');
  });

  it('a new describeProbeError on every render does not re-run discovery', async () => {
    // Hosts pass an inline arrow. If its identity reached `loadModels`, the discovery effect (which
    // depends on `loadModels`) would probe on every render.
    const port = createFakeExecutionPort();
    const listModels = vi.spyOn(port, 'listModels');
    const tab = (label: string) => (
      <ExecutionTab
        config={config()}
        onConfigChange={() => {}}
        port={port}
        presets={PRESETS}
        describeProbeError={(error) => `${label}: ${String(error)}`}
      />
    );
    const { rerender } = render(tab('first'));
    await waitFor(() => expect(listModels).toHaveBeenCalledTimes(1));

    rerender(tab('second'));
    rerender(tab('third'));

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(listModels).toHaveBeenCalledTimes(1);
  });
});
