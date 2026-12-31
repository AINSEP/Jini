import { act, render, screen, waitFor } from '../../../../../__tests__/ui-kit-render-support.js';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { createFakeExecutionPort } from '../../../dependencies.js';
import type { ByokConfig, ExecutionConfig, ExecutionPort, ProviderPreset } from '@jini-ai/core/contracts/execution';
import { ExecutionTab } from '../../../react/components/ExecutionTab.js';
import type { SimpleKeyConnectHost } from '../../../react/components/SimpleKeyConnect.hooks.js';
import type { ExecutionCredentialSaveState } from '../../../react/hooks/use-execution-credential.hooks.js';
import { syntheticKey } from '../../synthetic-key.js';

/**
 * @file `ExecutionTab`'s opt-in `simpleKeyConnect`: paste a key, see which provider it is for, press
 * Connect. The keys below are synthetic (the right start, then filler) and the port is a fake.
 */

const PRESETS: ProviderPreset[] = [
  { id: 'anthropic', title: 'Anthropic', protocol: 'anthropic', baseUrl: 'https://anthropic.example.com', preferredModels: [], kind: 'protocol', apiKeyPrefix: syntheticKey({ start: 'sk-', rest: 'ant-', tailLength: 0 }) },
  { id: 'openai', title: 'OpenAI', protocol: 'openai', baseUrl: 'https://openai.example.com/v1', preferredModels: [], kind: 'protocol', apiKeyPrefix: 'sk-' },
  { id: 'azure-openai', title: 'Azure OpenAI', protocol: 'openai', baseUrl: '', preferredModels: [], kind: 'protocol' },
  { id: 'openrouter', title: 'OpenRouter', protocol: 'openai', baseUrl: 'https://openrouter.example.com/v1', preferredModels: [], kind: 'gateway', apiKeyPrefix: syntheticKey({ start: 'sk-', rest: 'or-', tailLength: 0 }) },
];
const ANTHROPIC_KEY = syntheticKey({ start: 'sk-', rest: 'ant-api03-' });
const PLAIN_SK_KEY = syntheticKey({ start: 'sk-', rest: 'proj-' });
const UNKNOWN_KEY = syntheticKey({ start: 'zz-' });

const START: ExecutionConfig = {
  mode: 'byok',
  byok: { protocol: 'openai', providerId: 'openrouter', apiKey: '', baseUrl: 'https://openrouter.example.com/v1', model: '' },
  localCli: { agentId: null },
};

/** A port whose probes are recorded, so a test can say exactly what was sent and where. */
function recordingPort(overrides: Partial<ExecutionPort> = {}) {
  const base = createFakeExecutionPort({ models: ['first-model', 'second-model'], testResult: { ok: true, message: 'ok' } });
  const sent: Array<{ probe: string; config: ByokConfig }> = [];
  const port: ExecutionPort = {
    ...base,
    listModels: vi.fn(async (config: ByokConfig) => { sent.push({ probe: 'listModels', config }); return (overrides.listModels ?? base.listModels!)(config); }),
    testConnection: vi.fn(async (config: ByokConfig) => { sent.push({ probe: 'testConnection', config }); return (overrides.testConnection ?? base.testConnection)(config); }),
  };
  return { port, sent, sentKeys: () => sent.filter((entry) => entry.config.apiKey).map((entry) => entry.config) };
}

/** A host with a working credential controller: Save key and Save settings settle `saved`. */
function Harness({ port, initial = START, onSaved, presets = PRESETS, storedKey = false }: {
  port: ExecutionPort; initial?: ExecutionConfig; onSaved?: (patch: ByokConfig) => void; presets?: ProviderPreset[]; storedKey?: boolean;
}) {
  const [config, setConfig] = useState(initial);
  const [saveState, setSaveState] = useState<ExecutionCredentialSaveState>({ status: 'idle' });
  const [settingsSaveState, setSettingsSaveState] = useState<ExecutionCredentialSaveState>({ status: 'idle' });
  const [isSet, setIsSet] = useState(storedKey);
  const host: SimpleKeyConnectHost = {
    stored: { isSet, masked: isSet ? '••••0000' : '', baseUrl: config.byok.baseUrl },
    storedKeyIsForOtherEndpoint: false,
    saveState,
    settingsSaveState,
    saveKey: async () => {
      if (!config.byok.apiKey) return;
      setSaveState({ status: 'saved' });
      setIsSet(true);
      onSaved?.(config.byok);
      setConfig((current) => ({ ...current, byok: { ...current.byok, apiKey: '' } }));
    },
    saveSettings: async () => { setSettingsSaveState({ status: 'saved' }); },
    removeKey: async () => { setIsSet(false); },
  };
  return <ExecutionTab config={config} onConfigChange={setConfig} port={port} presets={presets} simpleKeyConnect={host} />;
}

const keyBox = () => screen.getByLabelText('Paste your API key');
// Once a key is connected the same box is labelled for replacing it, not for pasting the first one.
const keyBoxAfterConnect = () => screen.getByLabelText('Use a different key');
const connectButton = () => screen.getByRole('button', { name: 'Connect' });

describe('ExecutionTab simpleKeyConnect', () => {
  it('names the provider of a recognised key, and sends nothing while the person types', async () => {
    const { port, sentKeys } = recordingPort();
    render(<Harness port={port} />);
    await userEvent.type(keyBox(), ANTHROPIC_KEY);
    expect(screen.getByText('Looks like a key for Anthropic.')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Provider' })).toHaveValue('anthropic');
    expect(connectButton()).toBeEnabled();
    expect(screen.queryByText(/Sends to/)).not.toBeInTheDocument();
    expect(sentKeys()).toEqual([]);
  });

  it('asks which service a plain sk- key is for, and sends nothing until one is picked', async () => {
    const { port, sentKeys } = recordingPort();
    render(<Harness port={port} />);
    await userEvent.type(keyBox(), PLAIN_SK_KEY);
    expect(screen.getByText(/used by more than one service/)).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Provider' })).toHaveValue('');
    expect(connectButton()).toBeDisabled();
    await userEvent.type(keyBox(), '{Enter}');
    expect(sentKeys()).toEqual([]);

    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Provider' }), 'openai');
    await userEvent.click(connectButton());
    await waitFor(() => expect(sentKeys().length).toBeGreaterThan(0));
    for (const config of sentKeys()) expect(config).toMatchObject({ providerId: 'openai', baseUrl: 'https://openai.example.com/v1' });
  });

  it('asks which service an unknown key is for, without a guess', async () => {
    const { port, sentKeys } = recordingPort();
    render(<Harness port={port} />);
    await userEvent.type(keyBox(), UNKNOWN_KEY);
    expect(screen.getByText('Which service is this key for?')).toBeInTheDocument();
    expect(connectButton()).toBeDisabled();
    expect(sentKeys()).toEqual([]);
  });

  it('tries the key on the one provider shown, then saves it with the first listed model', async () => {
    const { port, sent } = recordingPort();
    const saved: ByokConfig[] = [];
    render(<Harness port={port} onSaved={(byok) => saved.push(byok)} />);
    await userEvent.type(keyBox(), ANTHROPIC_KEY);
    await userEvent.click(connectButton());

    await waitFor(() => expect(screen.getByText(/Key saved for Anthropic/)).toHaveTextContent('Key saved for Anthropic · first-model'));
    const withKey = sent.filter((entry) => entry.config.apiKey === ANTHROPIC_KEY);
    // The host's own model refresh may follow once the tested config is in place; Connect's own two come first.
    expect(withKey.slice(0, 2).map((entry) => entry.probe)).toEqual(['listModels', 'testConnection']);
    for (const entry of withKey) expect(entry.config).toMatchObject({ providerId: 'anthropic', baseUrl: 'https://anthropic.example.com' });
    expect(withKey[1]?.config.model).toBe('first-model');
    expect(saved).toEqual([expect.objectContaining({ providerId: 'anthropic', apiKey: ANTHROPIC_KEY, model: 'first-model' })]);
    expect(keyBoxAfterConnect()).toHaveValue('');
  });

  it('asks a per-account endpoint for its address and deployment, and tests that deployment without listing models', async () => {
    const { port, sent } = recordingPort();
    const saved: ByokConfig[] = [];
    render(<Harness port={port} onSaved={(byok) => saved.push(byok)} />);
    await userEvent.type(keyBox(), UNKNOWN_KEY);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Provider' }), 'azure-openai');
    await userEvent.type(screen.getByLabelText('Endpoint address'), 'https://my-account.example.com');
    expect(connectButton()).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Deployment name'), 'my-deployment');
    await userEvent.click(connectButton());

    await waitFor(() => expect(saved).toHaveLength(1));
    const withKey = sent.filter((entry) => entry.config.apiKey === UNKNOWN_KEY);
    // Connect itself lists nothing here: its first probe is the test of the typed deployment.
    expect(withKey[0]?.probe).toBe('testConnection');
    expect(withKey[0]?.config).toMatchObject({ providerId: 'azure-openai', baseUrl: 'https://my-account.example.com', model: 'my-deployment' });
    for (const entry of withKey) expect(entry.config).toMatchObject({ providerId: 'azure-openai', baseUrl: 'https://my-account.example.com' });
    expect(saved[0]).toMatchObject({ providerId: 'azure-openai', model: 'my-deployment' });
  });

  it('says what failed in plain words, keeps what was typed, and saves nothing', async () => {
    const { port } = recordingPort({ testConnection: async () => ({ ok: false, message: 'The provider did not accept this key.' }) });
    const saved: ByokConfig[] = [];
    render(<Harness port={port} onSaved={(byok) => saved.push(byok)} />);
    await userEvent.type(keyBox(), ANTHROPIC_KEY);
    await userEvent.click(connectButton());

    const alert = await screen.findByText(/^Could not connect:/);
    expect(alert).toHaveTextContent('Could not connect: The provider did not accept this key.');
    expect(alert.textContent).not.toContain(ANTHROPIC_KEY);
    expect(keyBox()).toHaveValue(ANTHROPIC_KEY);
    expect(saved).toEqual([]);
  });

  it('shows the provider reason with the key taken out when the provider echoes it back', async () => {
    const { port } = recordingPort({ testConnection: async () => ({ ok: false, message: `Key ${ANTHROPIC_KEY} was rejected (401).` }) });
    render(<Harness port={port} />);
    await userEvent.type(keyBox(), ANTHROPIC_KEY);
    await userEvent.click(connectButton());

    const alert = await screen.findByText(/^Could not connect:/);
    expect(alert).toHaveTextContent('Could not connect: Key [key hidden] was rejected (401).');
    expect(alert.textContent).not.toContain(ANTHROPIC_KEY);
  });

  it('sends nothing when the provider is changed after a failed test, until Connect is pressed again', async () => {
    const { port, sentKeys } = recordingPort({ testConnection: async () => ({ ok: false, message: 'Not accepted.' }) });
    render(<Harness port={port} />);
    await userEvent.type(keyBox(), PLAIN_SK_KEY);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Provider' }), 'openai');
    await userEvent.click(connectButton());
    await screen.findByText(/^Could not connect:/);
    const afterFirst = sentKeys().length;

    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Provider' }), 'openrouter');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sentKeys()).toHaveLength(afterFirst);

    await userEvent.click(connectButton());
    await waitFor(() => expect(sentKeys().length).toBeGreaterThan(afterFirst));
    for (const config of sentKeys().slice(afterFirst)) expect(config).toMatchObject({ providerId: 'openrouter', baseUrl: 'https://openrouter.example.com/v1' });
  });

  it('keeps the host\'s own base URL for the provider shown, and names it before Connect', async () => {
    const { port, sentKeys } = recordingPort();
    const initial: ExecutionConfig = { ...START, byok: { protocol: 'anthropic', providerId: 'anthropic', apiKey: '', baseUrl: 'https://proxy.example.com', model: '' } };
    render(<Harness port={port} initial={initial} />);
    await userEvent.type(keyBox(), ANTHROPIC_KEY);
    expect(screen.getByText('Sends to https://proxy.example.com')).toBeInTheDocument();
    expect(sentKeys()).toEqual([]);
    await userEvent.click(connectButton());
    await screen.findByText(/Key saved for Anthropic/);
    expect(sentKeys().length).toBeGreaterThan(0);
    for (const config of sentKeys()) expect(config).toMatchObject({ providerId: 'anthropic', baseUrl: 'https://proxy.example.com' });
  });

  it('names a saved address that is not the provider\'s default before anything is sent, and Connect uses exactly that one', async () => {
    const { port, sentKeys } = recordingPort();
    const initial: ExecutionConfig = {
      ...START,
      byok: { ...START.byok, savedByProviderId: { anthropic: { apiKey: '', baseUrl: 'https://saved.example.net/v1', model: '' } } },
    };
    render(<Harness port={port} initial={initial} />);
    await userEvent.type(keyBox(), ANTHROPIC_KEY);
    expect(screen.getByText('Sends to https://saved.example.net/v1')).toBeInTheDocument();
    expect(sentKeys()).toEqual([]);

    await userEvent.click(connectButton());
    await screen.findByText(/Key saved for Anthropic/);
    expect(sentKeys().length).toBeGreaterThan(0);
    for (const config of sentKeys()) expect(config).toMatchObject({ providerId: 'anthropic', baseUrl: 'https://saved.example.net/v1' });
    expect(screen.queryByText(/Sends to/)).not.toBeInTheDocument();
  });

  it('follows the provider picked by hand: the saved address of another provider is named, the default is not', async () => {
    const { port } = recordingPort();
    const initial: ExecutionConfig = {
      ...START,
      byok: { ...START.byok, savedByProviderId: { openai: { apiKey: '', baseUrl: 'https://saved.example.net/v1', model: '' } } },
    };
    render(<Harness port={port} initial={initial} />);
    await userEvent.type(keyBox(), PLAIN_SK_KEY);
    expect(screen.queryByText(/Sends to/)).not.toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Provider' }), 'openai');
    expect(screen.getByText('Sends to https://saved.example.net/v1')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Provider' }), 'openrouter');
    expect(screen.queryByText(/Sends to/)).not.toBeInTheDocument();
  });

  it('says where the key will go when the person picks another provider than the one its start names', async () => {
    const { port, sentKeys } = recordingPort();
    render(<Harness port={port} />);
    await userEvent.type(keyBox(), ANTHROPIC_KEY);
    expect(screen.getByText('Looks like a key for Anthropic.')).toBeInTheDocument();

    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Provider' }), 'openrouter');
    expect(screen.getByText('This looks like a key for Anthropic. It will be sent to OpenRouter.')).toBeInTheDocument();
    expect(screen.queryByText('Looks like a key for Anthropic.')).not.toBeInTheDocument();
    expect(sentKeys()).toEqual([]);

    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Provider' }), 'anthropic');
    expect(screen.getByText('Looks like a key for Anthropic.')).toBeInTheDocument();
  });

  it('uses the one provider a host offers, even for a key it cannot recognise', async () => {
    const { port, sentKeys } = recordingPort();
    const locked = PRESETS.filter((preset) => preset.id === 'openrouter');
    render(<Harness port={port} presets={locked} />);
    await userEvent.type(keyBox(), UNKNOWN_KEY);
    expect(screen.getByRole('combobox', { name: 'Provider' })).toHaveValue('openrouter');
    await userEvent.click(connectButton());
    await screen.findByText(/Key saved for OpenRouter/);
    for (const config of sentKeys()) expect(config).toMatchObject({ providerId: 'openrouter' });
  });

  it('opens saved settings unchanged: the same config writes as the form without it, and the saved model on the connected line', async () => {
    const saved: ExecutionConfig = { ...START, byok: { ...START.byok, model: 'saved-model', maxTokens: 1234 } };
    const withForm = vi.fn();
    const without = vi.fn();
    const first = render(<ExecutionTab config={saved} onConfigChange={without} port={recordingPort().port} presets={PRESETS} />);
    await new Promise((resolve) => setTimeout(resolve, 50));
    first.unmount();
    const { container } = render(<ExecutionTab config={saved} onConfigChange={withForm} port={recordingPort().port} presets={PRESETS} simpleKeyConnect={{
      stored: { isSet: true, masked: '••••0000', baseUrl: saved.byok.baseUrl }, storedKeyIsForOtherEndpoint: false,
      saveState: { status: 'idle' }, settingsSaveState: { status: 'idle' }, saveKey: async () => {}, saveSettings: async () => {},
    }} />);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(withForm.mock.calls).toEqual(without.mock.calls);
    expect(screen.getByText(/Key saved for OpenRouter/)).toHaveTextContent('Key saved for OpenRouter · saved-model');
    expect(container.querySelector('details.jini-byok-more')).not.toHaveAttribute('open');
  });

  it('says the key is saved, not that it is connected, while a stored key has no model chosen', () => {
    const { port } = recordingPort();
    const anthropic: ExecutionConfig = { ...START, byok: { ...START.byok, protocol: 'anthropic', providerId: 'anthropic', baseUrl: 'https://anthropic.example.com', model: '' } };
    render(<Harness port={port} initial={anthropic} storedKey />);
    expect(screen.getByText('Key saved for Anthropic · no model chosen')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change model' })).toBeInTheDocument();
  });

  it('names the chosen model but still says only that the key is saved, since a stored key is not tested when the page loads', () => {
    const { port } = recordingPort();
    const anthropic: ExecutionConfig = { ...START, byok: { ...START.byok, protocol: 'anthropic', providerId: 'anthropic', baseUrl: 'https://anthropic.example.com', model: 'chosen-model' } };
    render(<Harness port={port} initial={anthropic} storedKey />);
    expect(screen.getByText('Key saved for Anthropic · chosen-model')).toBeInTheDocument();
    expect(screen.queryByText(/no model chosen/)).not.toBeInTheDocument();
    expect(screen.queryByText(/connected/i)).not.toBeInTheDocument();
  });

  it('keeps every existing control under a closed Advanced, and Change model opens it', async () => {
    const { port } = recordingPort();
    render(<Harness port={port} />);
    const advanced = screen.getByText('Advanced').closest('details')!;
    expect(advanced).not.toHaveAttribute('open');
    expect(advanced.querySelector('[role="tablist"][aria-label="Protocols"]')).not.toBeNull();
    // The rows' spacing lives on this wrapper: a `details` body sits in its own box, so a gap on the
    // `details` itself would not reach the rows.
    expect(advanced.querySelector(':scope > .jini-byok-more-body [role="tablist"][aria-label="Protocols"]')).not.toBeNull();

    await userEvent.type(keyBox(), ANTHROPIC_KEY);
    await userEvent.click(connectButton());
    await userEvent.click(await screen.findByRole('button', { name: 'Change model' }));
    expect(advanced).toHaveAttribute('open');
  });

  it('asks before removing the saved key', async () => {
    const { port } = recordingPort();
    render(<Harness port={port} />);
    await userEvent.type(keyBox(), ANTHROPIC_KEY);
    await userEvent.click(connectButton());
    await userEvent.click(await screen.findByRole('button', { name: 'Remove key' }));
    expect(screen.getByText('Remove the saved key for Anthropic?')).toBeInTheDocument();
    expect(screen.getByText(/Key saved for Anthropic/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(screen.queryByText(/Key saved for/)).not.toBeInTheDocument());
  });
});

describe('ExecutionTab without simpleKeyConnect', () => {
  it('renders the full form as before: no key box, no Connect, no Advanced wrapper', () => {
    const { port } = recordingPort();
    const { container } = render(<ExecutionTab config={START} onConfigChange={() => {}} port={port} presets={PRESETS} />);
    expect(container.querySelector('.jini-simple-key')).toBeNull();
    expect(container.querySelector('details.jini-byok-more')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull();
    const byok = container.querySelector('.jini-settings-byok')!;
    expect(byok.firstElementChild?.tagName).not.toBe('DETAILS');
  });
});

/** A host whose key is saved from outside Connect (the full form), and whose two saves can be made to answer apart. */
function ExternalSaveHarness({ port, initialSave = { status: 'idle' }, ownSaves }: {
  port: ExecutionPort;
  initialSave?: ExecutionCredentialSaveState;
  ownSaves?: { keyAnswers: Promise<void>; settingsError: string };
}) {
  const [config, setConfig] = useState(START);
  const [saveState, setSaveState] = useState<ExecutionCredentialSaveState>(initialSave);
  const [settingsSaveState, setSettingsSaveState] = useState<ExecutionCredentialSaveState>({ status: 'idle' });
  const host: SimpleKeyConnectHost = {
    stored: { isSet: false, masked: '', baseUrl: config.byok.baseUrl },
    storedKeyIsForOtherEndpoint: false,
    saveState,
    settingsSaveState,
    saveKey: async () => {
      setSaveState({ status: 'saving' });
      await ownSaves?.keyAnswers;
      setSaveState({ status: 'saved' });
    },
    saveSettings: async () => {
      setSettingsSaveState(ownSaves ? { status: 'error', message: ownSaves.settingsError } : { status: 'saved' });
    },
  };
  return (
    <>
      <button type="button" onClick={() => setSaveState({ status: 'saving' })}>host starts saving</button>
      <button type="button" onClick={() => setSaveState({ status: 'saved' })}>host saved</button>
      <ExecutionTab config={config} onConfigChange={setConfig} port={port} presets={PRESETS} simpleKeyConnect={host} />
    </>
  );
}

describe('ExecutionTab simpleKeyConnect after a failed Connect', () => {
  const refusing = () => recordingPort({ testConnection: async () => ({ ok: false, message: 'Not accepted.' }) }).port;
  const failConnect = async () => {
    await userEvent.type(keyBox(), ANTHROPIC_KEY);
    await userEvent.click(connectButton());
    await screen.findByText(/^Could not connect:/);
  };

  it('drops the failure line once the host saves a key some other way', async () => {
    render(<ExternalSaveHarness port={refusing()} />);
    await failConnect();
    await userEvent.click(screen.getByRole('button', { name: 'host starts saving' }));
    await userEvent.click(screen.getByRole('button', { name: 'host saved' }));
    await waitFor(() => expect(screen.queryByText(/^Could not connect:/)).not.toBeInTheDocument());
  });

  it('keeps a fresh failure when an older save had already succeeded', async () => {
    render(<ExternalSaveHarness port={refusing()} initialSave={{ status: 'saved' }} />);
    await failConnect();
    expect(screen.getByText(/^Could not connect:/)).toHaveTextContent('Not accepted.');
  });

  it('keeps the failure of its own settings save when its own key save answers afterwards', async () => {
    let answer!: () => void;
    const keyAnswers = new Promise<void>((resolve) => { answer = resolve; });
    render(<ExternalSaveHarness port={recordingPort().port} ownSaves={{ keyAnswers, settingsError: 'settings refused' }} />);
    await userEvent.type(keyBox(), ANTHROPIC_KEY);
    await userEvent.click(connectButton());
    await act(async () => { answer(); });
    expect(await screen.findByText(/^Could not connect:/)).toHaveTextContent('settings refused');
  });
});

describe('ExecutionTab simpleKeyConnect with a refused key', () => {
  const refusedLine = 'Anthropic did not accept this key. Check it and paste it again.';
  /** A probe verdict as the HTTP adapter passes it through: the provider's text and its status. */
  const verdict = (providerStatus: number) => ({ ok: false, message: 'invalid x-api-key', providerStatus });
  const rejection = (providerStatus: number) => Object.assign(new Error('invalid x-api-key'), { providerStatus });

  async function connect(overrides: Partial<ExecutionPort>) {
    render(<Harness port={recordingPort(overrides).port} />);
    await userEvent.type(keyBox(), ANTHROPIC_KEY);
    await userEvent.click(connectButton());
    // The full form below renders alerts of its own; this is Connect's line.
    await waitFor(() => expect(document.querySelector('.jini-simple-key-error')).not.toBeNull());
    return document.querySelector('.jini-simple-key-error')!;
  }

  it.each([
    ['model list', { listModels: async () => { throw rejection(401); } }],
    ['connection test', { testConnection: async () => verdict(401) }],
  ])('says so in plain words when the %s answers 401', async (_probe, overrides) => {
    const alert = await connect(overrides);
    expect(alert).toHaveTextContent(refusedLine);
    expect(alert.textContent).not.toContain('invalid x-api-key');
    expect(alert.textContent).not.toContain(ANTHROPIC_KEY);
  });

  it.each([
    ['a 403', { testConnection: async () => verdict(403) }],
    ['the host\'s own 401', { listModels: async () => { throw Object.assign(new Error('invalid x-api-key'), { status: 401 }); } }],
  ])('keeps the specific text for %s', async (_case, overrides) => {
    expect(await connect(overrides)).toHaveTextContent('Could not connect: invalid x-api-key');
  });

  it('says it on the full form\'s model line too', async () => {
    const stored: ExecutionConfig = { ...START, byok: { protocol: 'anthropic', providerId: 'anthropic', apiKey: ANTHROPIC_KEY, baseUrl: 'https://anthropic.example.com', model: '' } };
    render(<Harness port={recordingPort({ listModels: async () => { throw rejection(401); } }).port} initial={stored} />);
    await userEvent.click(screen.getByText('Advanced'));
    expect(await screen.findByText(refusedLine)).toBeInTheDocument();
    expect(screen.queryByText(/Could not load live models/)).not.toBeInTheDocument();
  });
});
