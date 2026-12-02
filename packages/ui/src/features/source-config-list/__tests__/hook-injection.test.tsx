import { SourceConfigTrustOptions } from '../react/components/SourceConfigTrustOptions.js';
import type { ComponentProps } from 'react';
import { render, screen } from '../../../__tests__/ui-kit-render-support.js';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider, type useT } from '../../i18n/index.js';
import type { TranslationDict } from '../../i18n/types.js';
import { validateSourceDraft } from '../rules.js';
import type { SourceFieldSpec } from '../types.js';
import { SourceConfigAddForm } from '../react/components/SourceConfigAddForm.js';
import { SourceConfigField } from '../react/components/SourceConfigField.js';
import { SourceConfigItemCard } from '../react/components/SourceConfigItemCard.js';
import { SourceConfigTestControl } from '../react/components/SourceConfigTestControl.js';

/** A translator that is visibly not the key, so the assertion proves the injected hook ran. */
const useQuotingT: typeof useT = () => (key) => `«${key}»`;

const FR: TranslationDict = {
  'Add source': 'Ajouter une source',
  Test: 'Tester',
  URL: 'Adresse',
  'API key': 'Clé API',
  'Enter key': 'Saisir la clé',
  Show: 'Afficher',
  Select: 'Choisir',
  'Select…': 'Choisissez…',
  'Adding…': 'Ajout…',
  Cancel: 'Annuler',
  Trusted: 'Fiable',
  '{label} is required.': '{label} est obligatoire.',
};

function inFrench(ui: React.ReactNode) {
  return <I18nProvider dictionaries={{ fr: FR }} initialLocale="fr">{ui}</I18nProvider>;
}

const URL_FIELD: SourceFieldSpec = { key: 'url', label: 'URL', kind: 'url', required: true };

function addFormProps(): ComponentProps<typeof SourceConfigAddForm> {
  const values = { url: '' };
  return {
    fieldSpecs: [URL_FIELD],
    values,
    validation: validateSourceDraft({ fieldSpecs: [URL_FIELD], values }),
    submitAttempted: false,
    submitting: false,
    onFieldChange: vi.fn(),
    onSubmit: vi.fn(),
  };
}

describe('SourceConfigAddForm translation hook', () => {
  it('renders the translator supplied through useTHook', () => {
    render(<SourceConfigAddForm {...addFormProps()} useTHook={useQuotingT} />);
    expect(screen.getByRole('button', { name: '«Add source»' })).toBeInTheDocument();
  });

  it('renders the translated submit label from the real provider, not the key', () => {
    render(inFrench(<SourceConfigAddForm {...addFormProps()} />));
    expect(screen.getByRole('button', { name: 'Ajouter une source' })).toBeInTheDocument();
  });

  it('keeps provider copy for busy and Cancel controls while the injected translator owns the submit error', () => {
    render(inFrench(
      <SourceConfigAddForm
        {...addFormProps()} submitting submitError="Failed" onCancel={vi.fn()} useTHook={useQuotingT}
      />,
    ));
    expect(screen.getByRole('button', { name: 'Ajout…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Annuler' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('«Failed»');
  });

  it('keeps provider-translated alerts tied to each field when add and edit are mounted together', async () => {
    const user = userEvent.setup();
    const onUpdate = vi.fn();
    render(inFrench(<>
      <SourceConfigAddForm {...addFormProps()} submitAttempted useTHook={useQuotingT} agentHandle="add" />
      <SourceConfigItemCard
        source={{ id: 'saved', label: 'Server', fields: {} }}
        fieldSpecs={[URL_FIELD]}
        capabilities={{ canRefresh: false, canSetTrust: false, canTest: false, canUpdate: true }}
        removing={false}
        testing={false}
        updating={false}
        onRemove={vi.fn()}
        onTest={vi.fn()}
        onUpdate={onUpdate}
        agentHandle="edit"
      />
    </>));
    expect(screen.getByRole('button', { name: '«Add source»' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Adresse est obligatoire.');
    await user.click(screen.getByRole('button', { name: 'Server' }));
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(onUpdate).not.toHaveBeenCalled();

    const fields = screen.getAllByRole('textbox', { name: /Adresse/ });
    expect(fields.map((field) => field.getAttribute('data-agent-element'))).toEqual(['add-field-url', 'edit-field-url']);
    expect(fields.map((field) => field.getAttribute('aria-describedby'))).toEqual([
      'source-config-field-url-error',
      'source-config-item-card-saved-field-url-error',
    ]);
    for (const field of fields) expect(field).toHaveAccessibleDescription('Adresse est obligatoire.');
  });
});

describe('SourceConfigField translation hook', () => {
  it('preserves the provider’s control copy when the outer field uses an injected translator', () => {
    render(inFrench(<>
      <SourceConfigField
        spec={{ key: 'key', kind: 'password', label: 'API key', placeholder: 'Enter key' }}
        value="" onChange={vi.fn()} useTHook={useQuotingT}
      />
      <SourceConfigField
        spec={{ key: 'mode', kind: 'select', label: 'Mode', options: [{ value: 'select', label: 'Select' }] }}
        value="" onChange={vi.fn()} useTHook={useQuotingT}
      />
    </>));
    expect(screen.getByText('«API key»')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Saisir la clé')).toHaveAccessibleName('Clé API');
    expect(screen.getByRole('button', { name: 'Afficher Clé API' })).toBeInTheDocument();
    expect(screen.getByText('Choisissez…')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Choisir' })).toBeInTheDocument();
  });
});

describe('SourceConfigTestControl translation hook', () => {
  it('renders the translator supplied through useTHook', () => {
    render(<SourceConfigTestControl running={false} onTest={vi.fn()} useTHook={useQuotingT} />);
    expect(screen.getByRole('button', { name: '«Test»' })).toBeInTheDocument();
  });

  it('renders the translated button label from the real provider, not the key', () => {
    render(inFrench(<SourceConfigTestControl running={false} onTest={vi.fn()} />));
    expect(screen.getByRole('button', { name: 'Tester' })).toBeInTheDocument();
  });
});

const TRUST_OPTIONS = [{ value: 'trusted', label: 'Trusted' }];
describe('SourceConfigTrustOptions translation hook', () => {
  it('renders the translator supplied through useTHook for the placeholder and each option', () => {
    render(<select><SourceConfigTrustOptions trustOptions={TRUST_OPTIONS} useTHook={useQuotingT} /></select>);
    expect(screen.getByText('«Select…»')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '«Trusted»' })).toBeInTheDocument();
  });

  it('renders translated options from the real provider, not the keys', () => {
    render(inFrench(<select><SourceConfigTrustOptions trustOptions={TRUST_OPTIONS} /></select>));
    expect(screen.getByRole('option', { name: 'Fiable' })).toBeInTheDocument();
    expect(screen.getByText('Choisissez…')).toBeInTheDocument();
  });
});
