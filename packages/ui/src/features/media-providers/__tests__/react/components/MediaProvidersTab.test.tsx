import { render, screen, waitFor } from '../../../../../__tests__/ui-kit-render-support.js';
import userEvent from '@testing-library/user-event';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { I18nProvider, type useT } from '../../../../i18n/index.js';
import { identityCatalogPolicy as catalogPolicy } from '../../catalog-policy.fixture.js';
import { createFakeMediaProvidersPort } from '../../../dependencies.js';
import type { MediaProvidersPort } from '../../../ports.js';
import type { MediaProviderOption } from '../../../types.js';
import { MediaProvidersTab, type MediaProvidersTabProps } from '../../../react/components/MediaProvidersTab.js';
import { useMediaProvidersTab } from '../../../react/hooks/useMediaProvidersTab.js';

const CATALOG: readonly MediaProviderOption[] = [
  { id: 'alpha', label: 'Alpha Images', defaultBaseUrl: 'https://alpha.example.com' },
  { id: 'bravo', label: 'Bravo Video', models: ['bravo-fast', 'bravo-hq'] },
];

/** A translator that is visibly not the key, so the assertion proves the injected hook ran. */
const useQuotingT: typeof useT = () => (key) => `«${key}»`;

describe('MediaProvidersTab', () => {
  it('requires the media-providers state hook', () => {
    expectTypeOf<Pick<MediaProvidersTabProps, 'useMediaProvidersTabHook'>>().toEqualTypeOf<{
      useMediaProvidersTabHook: typeof useMediaProvidersTab;
    }>();
  });

  it('renders every catalog provider, configured ones first', async () => {
    const port = createFakeMediaProvidersPort({ providers: { bravo: { apiKeyConfigured: true, apiKeyTail: '9999' } } });
    render(<MediaProvidersTab useMediaProvidersTabHook={useMediaProvidersTab} catalogPolicy={catalogPolicy} port={port} catalog={CATALOG} />);
    await screen.findByText('Bravo Video');
    const cards = screen.getAllByRole('textbox').length; // sanity: fields rendered
    expect(cards).toBeGreaterThan(0);

    const headings = screen.getAllByText(/Alpha Images|Bravo Video/).map((el) => el.textContent);
    expect(headings.indexOf('Bravo Video')).toBeLessThan(headings.indexOf('Alpha Images'));
  });

  it('pinnedProviderIds renders that provider first even though it is unconfigured and the other one is configured', async () => {
    const port = createFakeMediaProvidersPort({ providers: { bravo: { apiKeyConfigured: true, apiKeyTail: '9999' } } });
    render(<MediaProvidersTab useMediaProvidersTabHook={useMediaProvidersTab} catalogPolicy={catalogPolicy} port={port} catalog={CATALOG} pinnedProviderIds={['alpha']} />);
    await screen.findByText('Bravo Video');

    const headings = screen.getAllByText(/Alpha Images|Bravo Video/).map((el) => el.textContent);
    expect(headings.indexOf('Alpha Images')).toBeLessThan(headings.indexOf('Bravo Video'));
  });

  it('a divider separates the pinned provider from the rest of the list', async () => {
    const port = createFakeMediaProvidersPort();
    const { container } = render(<MediaProvidersTab useMediaProvidersTabHook={useMediaProvidersTab} catalogPolicy={catalogPolicy} port={port} catalog={CATALOG} pinnedProviderIds={['alpha']} />);
    await screen.findByText('Bravo Video');
    expect(container.querySelectorAll('.jini-media-provider-divider')).toHaveLength(1);
  });

  it('no divider renders when pinnedProviderIds is omitted (every pre-existing caller)', async () => {
    const port = createFakeMediaProvidersPort();
    const { container } = render(<MediaProvidersTab useMediaProvidersTabHook={useMediaProvidersTab} catalogPolicy={catalogPolicy} port={port} catalog={CATALOG} />);
    await screen.findByText('Bravo Video');
    expect(container.querySelectorAll('.jini-media-provider-divider')).toHaveLength(0);
  });

  it('no divider renders when every catalog entry is pinned — nothing to separate from', async () => {
    const port = createFakeMediaProvidersPort();
    const { container } = render(<MediaProvidersTab useMediaProvidersTabHook={useMediaProvidersTab} catalogPolicy={catalogPolicy} port={port} catalog={CATALOG} pinnedProviderIds={['alpha', 'bravo']} />);
    await screen.findByText('Bravo Video');
    expect(container.querySelectorAll('.jini-media-provider-divider')).toHaveLength(0);
  });

  it('renders an explicitly empty host catalog without selecting vendors', async () => {
    const port = createFakeMediaProvidersPort();
    render(<MediaProvidersTab useMediaProvidersTabHook={useMediaProvidersTab} catalogPolicy={catalogPolicy} port={port} catalog={[]} />);
    await screen.findByText('No media providers configured yet.');
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
  });

  it('shows a masked Saved badge for a marker-only entry', async () => {
    const port = createFakeMediaProvidersPort({ providers: { alpha: { apiKeyConfigured: true, apiKeyTail: '4242' } } });
    render(<MediaProvidersTab useMediaProvidersTabHook={useMediaProvidersTab} catalogPolicy={catalogPolicy} port={port} catalog={CATALOG} />);
    expect(await screen.findByText('Saved (••••4242)')).toBeInTheDocument();
  });

  it('shows the empty-state hint when nothing is configured', async () => {
    const port = createFakeMediaProvidersPort();
    render(<MediaProvidersTab useMediaProvidersTabHook={useMediaProvidersTab} catalogPolicy={catalogPolicy} port={port} catalog={CATALOG} />);
    expect(await screen.findByText('No media providers configured yet.')).toBeInTheDocument();
  });

  it('typing an API key marks the row unsaved and enables Save changes', async () => {
    const port = createFakeMediaProvidersPort();
    render(<MediaProvidersTab useMediaProvidersTabHook={useMediaProvidersTab} catalogPolicy={catalogPolicy} port={port} catalog={CATALOG} />);
    await screen.findByText('No media providers configured yet.');

    const saveButton = screen.getByRole('button', { name: 'Save changes' });
    expect(saveButton).toBeDisabled();

    await userEvent.type(screen.getByLabelText('Alpha Images API key'), 'sk-1');
    expect(await screen.findByText('Unsaved')).toBeInTheDocument();
    expect(saveButton).toBeEnabled();
  });

  it('Save changes persists every edited provider and shows a saved notice', async () => {
    const port = createFakeMediaProvidersPort();
    const saveSpy = vi.spyOn(port, 'saveMediaProviders');
    render(<MediaProvidersTab useMediaProvidersTabHook={useMediaProvidersTab} catalogPolicy={catalogPolicy} port={port} catalog={CATALOG} />);
    await screen.findByText('No media providers configured yet.');

    await userEvent.type(screen.getByLabelText('Alpha Images API key'), 'sk-1');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(saveSpy).toHaveBeenCalledWith({ alpha: { apiKey: 'sk-1' } }));
    expect(await screen.findByRole('status')).toHaveTextContent('Saved.');
  });

  it('shows a save error and keeps the field editable when the save rejects', async () => {
    const port: MediaProvidersPort = {
      fetchMediaProviders: () => Promise.resolve({}),
      saveMediaProviders: () => Promise.reject(new Error('quota exceeded')),
    };
    render(<MediaProvidersTab useMediaProvidersTabHook={useMediaProvidersTab} catalogPolicy={catalogPolicy} port={port} catalog={CATALOG} />);
    await screen.findByText('No media providers configured yet.');

    await userEvent.type(screen.getByLabelText('Alpha Images API key'), 'sk-1');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save media providers. quota exceeded');
    expect(screen.getByLabelText('Alpha Images API key')).toHaveValue('sk-1');
  });

  it('Clear removes a configured provider and disables itself once nothing is left to clear', async () => {
    const port = createFakeMediaProvidersPort({ providers: { alpha: { apiKeyConfigured: true, apiKeyTail: '1111' } } });
    render(<MediaProvidersTab useMediaProvidersTabHook={useMediaProvidersTab} catalogPolicy={catalogPolicy} port={port} catalog={CATALOG} />);
    await screen.findByText('Saved (••••1111)');

    const clearButton = screen.getByRole('button', { name: 'Alpha Images Clear' });
    expect(clearButton).toBeEnabled();
    await userEvent.click(clearButton);

    await waitFor(() => expect(screen.queryByText('Saved (••••1111)')).not.toBeInTheDocument());
    expect(clearButton).toBeDisabled();
  });

  it('the Clear button starts disabled for an unconfigured provider', async () => {
    const port = createFakeMediaProvidersPort();
    render(<MediaProvidersTab useMediaProvidersTabHook={useMediaProvidersTab} catalogPolicy={catalogPolicy} port={port} catalog={CATALOG} />);
    await screen.findByText('No media providers configured yet.');
    expect(screen.getByRole('button', { name: 'Alpha Images Clear' })).toBeDisabled();
  });

  it('toggles the API key field between masked and revealed', async () => {
    const port = createFakeMediaProvidersPort();
    render(<MediaProvidersTab useMediaProvidersTabHook={useMediaProvidersTab} catalogPolicy={catalogPolicy} port={port} catalog={CATALOG} />);
    await screen.findByText('No media providers configured yet.');

    const input = screen.getByLabelText('Alpha Images API key');
    expect(input).toHaveAttribute('type', 'password');
    expect(input.closest('.jini-secret')).not.toBeNull();
    expect(input.closest('label')).toBeNull();
    expect(screen.getByRole('button', { name: 'Show Alpha Images API key' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Show Alpha Images API key' }));
    expect(input).toHaveAttribute('type', 'text');

    expect(screen.getByRole('button', { name: 'Hide Alpha Images API key' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Hide Alpha Images API key' }));
    expect(input).toHaveAttribute('type', 'password');
  });

  it('shows a "uses X by default" hint only while the base URL is blank', async () => {
    const port = createFakeMediaProvidersPort();
    render(<MediaProvidersTab useMediaProvidersTabHook={useMediaProvidersTab} catalogPolicy={catalogPolicy} port={port} catalog={CATALOG} />);
    await screen.findByText('No media providers configured yet.');

    expect(screen.getByText('Uses https://alpha.example.com by default.')).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText('Alpha Images Base URL'), 'https://typed.example.com');
    expect(screen.queryByText('Uses https://alpha.example.com by default.')).not.toBeInTheDocument();
  });

  it('a typed base URL is never echoed back as the "by default" hint', async () => {
    const port = createFakeMediaProvidersPort();
    render(<MediaProvidersTab useMediaProvidersTabHook={useMediaProvidersTab} catalogPolicy={catalogPolicy} port={port} catalog={CATALOG} />);
    await screen.findByText('No media providers configured yet.');

    await userEvent.type(screen.getByLabelText('Alpha Images Base URL'), 'https://typed.example.com');
    expect(screen.queryByText(/by default\./)).not.toBeInTheDocument();
  });

  it('typing a model updates that provider and marks it unsaved', async () => {
    const port = createFakeMediaProvidersPort();
    render(<MediaProvidersTab useMediaProvidersTabHook={useMediaProvidersTab} catalogPolicy={catalogPolicy} port={port} catalog={CATALOG} />);
    await screen.findByText('No media providers configured yet.');

    await userEvent.type(screen.getByLabelText('Bravo Video Model'), 'bravo-hq');
    expect(screen.getByLabelText('Bravo Video Model')).toHaveValue('bravo-hq');
    expect(await screen.findByText('Unsaved')).toBeInTheDocument();
  });

  it('renders a Model field with a datalist only for a catalog entry that advertises models', async () => {
    const port = createFakeMediaProvidersPort();
    const { container } = render(<MediaProvidersTab useMediaProvidersTabHook={useMediaProvidersTab} catalogPolicy={catalogPolicy} port={port} catalog={CATALOG} />);
    await screen.findByText('No media providers configured yet.');

    const bravoModelInput = screen.getByLabelText('Bravo Video Model');
    expect(bravoModelInput).toHaveAttribute('list');
    expect(container.querySelectorAll('option[value="bravo-fast"]')).toHaveLength(1);

    // Alpha's catalog entry has no `models`, so — matching the origin's
    // per-provider variation (e.g. OpenAI, ElevenLabs) — it gets no Model
    // field at all, not an empty one. See `MediaProvidersTab.tsx`.
    expect(screen.queryByLabelText('Alpha Images Model')).not.toBeInTheDocument();
  });

  it('shows an unreachable notice and preserves local edits instead of clearing the form', async () => {
    const port = createFakeMediaProvidersPort({ unreachable: true });
    render(
      <MediaProvidersTab
        useMediaProvidersTabHook={useMediaProvidersTab}
        catalogPolicy={catalogPolicy}
        port={port}
        catalog={CATALOG}
        initialProviders={{ alpha: { apiKey: 'from-local-cache' } }}
      />,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not reach the server. Showing local changes only.');
    expect(screen.getByLabelText('Alpha Images API key')).toHaveValue('from-local-cache');
  });

  it('Reload re-fetches from the daemon', async () => {
    const port = createFakeMediaProvidersPort();
    const fetchSpy = vi.spyOn(port, 'fetchMediaProviders');
    render(<MediaProvidersTab useMediaProvidersTabHook={useMediaProvidersTab} catalogPolicy={catalogPolicy} port={port} catalog={CATALOG} />);
    await screen.findByText('No media providers configured yet.');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
  });

  it('renders every custom label when a full labels override is supplied', async () => {
    const port = createFakeMediaProvidersPort({ providers: { alpha: { apiKeyConfigured: true, apiKeyTail: '5678' } } });
    render(
      <MediaProvidersTab
        useMediaProvidersTabHook={useMediaProvidersTab}
        catalogPolicy={catalogPolicy}
        port={port}
        catalog={CATALOG}
        labels={{
          title: 'Custom title',
          description: 'Custom description',
          reloadLabel: 'Custom reload',
          reloadingLabel: 'Custom reloading',
          unreachableLabel: 'Custom unreachable',
          emptyStateLabel: 'Custom empty',
          apiKeyLabel: 'Custom API key',
          apiKeyPlaceholder: 'Custom paste key',
          showKeyLabel: 'Custom show',
          hideKeyLabel: 'Custom hide',
          baseUrlLabel: 'Custom base URL',
          baseUrlPlaceholder: 'Custom base placeholder',
          baseUrlDefaultHintTemplate: 'Custom default is {url}',
          modelLabel: 'Custom model',
          modelPlaceholder: 'Custom model placeholder',
          savedWithMaskTemplate: 'Custom saved {mask}',
          unsavedLabel: 'Custom unsaved',
          clearLabel: 'Custom clear',
          saveChangesLabel: 'Custom save changes',
          savingLabel: 'Custom saving',
          savedNoticeLabel: 'Custom saved notice',
          saveErrorLabel: 'Custom save error',
        }}
      />,
    );
    expect(await screen.findByText('Custom title')).toBeInTheDocument();
    expect(screen.getByText('Custom description')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Custom reload' })).toBeInTheDocument();
    expect(screen.getAllByText('Custom API key').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Custom base URL').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Custom model').length).toBeGreaterThan(0);
    expect(screen.getByText('Custom default is https://alpha.example.com')).toBeInTheDocument();
    expect(screen.getByText('Custom saved ••••5678')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Alpha Images Custom clear' })).toBeInTheDocument();
    const toggle = screen.getByRole('button', { name: 'Custom show Alpha Images Custom API key' });
    await userEvent.click(toggle);
    expect(screen.getByRole('button', { name: 'Custom hide Alpha Images Custom API key' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Custom save changes' })).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText('Bravo Video Custom API key'), 'sk-1');
    expect(await screen.findByText('Custom unsaved')).toBeInTheDocument();
  });

  it('publishes one distinct agent sub-handle per provider card when agentHandle is given', async () => {
    const port = createFakeMediaProvidersPort();
    render(<MediaProvidersTab useMediaProvidersTabHook={useMediaProvidersTab} catalogPolicy={catalogPolicy} port={port} catalog={CATALOG} agentHandle="media" />);
    const alphaKey = await screen.findByLabelText('Alpha Images API key');
    for (const secretControl of [alphaKey, screen.getByRole('button', { name: 'Show Alpha Images API key' })]) {
      expect(secretControl).toHaveAttribute('data-agent-private', '');
      expect(secretControl.getAttributeNames().filter(name => name.startsWith('data-agent-'))).toEqual(['data-agent-private']);
    }
    expect(screen.getByLabelText('Alpha Images Base URL')).toHaveAttribute('data-agent-element', 'media-alpha-base-url');
    expect(screen.getByLabelText('Bravo Video Clear').getAttribute('data-agent-element')).toBe('media-bravo-clear');
    expect(screen.getByRole('button', { name: 'Reload' }).getAttribute('data-agent-element')).toBe('media-reload');
  });

  it('publishes no agent handles when agentHandle is omitted', async () => {
    const port = createFakeMediaProvidersPort();
    render(<MediaProvidersTab useMediaProvidersTabHook={useMediaProvidersTab} catalogPolicy={catalogPolicy} port={port} catalog={CATALOG} />);
    const alphaKey = await screen.findByLabelText('Alpha Images API key');
    expect(alphaKey.getAttribute('data-agent-element')).toBeNull();
  });

  it('the API-key input renders autocomplete="new-password", NOT "off"', async () => {
    // Same defect as `ByokProviderForm`'s API-key field (see that component's own
    // `credential-hygiene` suite): Chrome deliberately ignores `autoComplete="off"` on
    // credential-shaped fields, so `off` here let a saved password autofill an API-key box.
    // Asserts the RENDERED ATTRIBUTE, because the prop is not what Chrome reads.
    const port = createFakeMediaProvidersPort();
    render(<MediaProvidersTab useMediaProvidersTabHook={useMediaProvidersTab} catalogPolicy={catalogPolicy} port={port} catalog={CATALOG} />);
    const keyInput = await screen.findByLabelText('Alpha Images API key');
    expect(keyInput.getAttribute('autocomplete')).toBe('new-password');
  });

  it('renders translated copy when mounted under an I18nProvider with a matching dictionary', async () => {
    const port = createFakeMediaProvidersPort();
    render(
      <I18nProvider dictionaries={{ fr: { 'Media providers': 'Fournisseurs de médias' } }} initialLocale="fr">
        <MediaProvidersTab useMediaProvidersTabHook={useMediaProvidersTab} catalogPolicy={catalogPolicy} port={port} catalog={CATALOG} />
      </I18nProvider>,
    );
    expect(await screen.findByText('Fournisseurs de médias')).toBeInTheDocument();
  });

  it('renders the translator supplied through useTHook', async () => {
    const port = createFakeMediaProvidersPort();
    render(<MediaProvidersTab useMediaProvidersTabHook={useMediaProvidersTab} catalogPolicy={catalogPolicy} port={port} catalog={CATALOG} useTHook={useQuotingT} />);
    expect(await screen.findByText('«Media providers»')).toBeInTheDocument();
  });
});
