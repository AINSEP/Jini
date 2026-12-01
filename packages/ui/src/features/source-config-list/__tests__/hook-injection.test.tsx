import type { ComponentProps } from 'react';
import { render, screen } from '../../../__tests__/ui-kit-render-support.js';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider, type useT } from '../../i18n/index.js';
import type { TranslationDict } from '../../i18n/types.js';
import { validateSourceDraft } from '../rules.js';
import type { SourceFieldSpec } from '../types.js';
import { SourceConfigAddForm } from '../react/components/SourceConfigAddForm.js';
import { SourceConfigTestControl } from '../react/components/SourceConfigTestControl.js';

/** A translator that is visibly not the key, so the assertion proves the injected hook ran. */
const useQuotingT: typeof useT = () => (key) => `«${key}»`;

const FR: TranslationDict = { 'Add source': 'Ajouter une source', Test: 'Tester' };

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
