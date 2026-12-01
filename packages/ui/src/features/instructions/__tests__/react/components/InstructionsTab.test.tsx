import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider, type useT } from '../../../../i18n/index.js';
import { InstructionsTab } from '../../../react/components/InstructionsTab.js';

/** A translator that is visibly not the key, so the assertion proves the injected hook ran. */
const useQuotingT: typeof useT = () => (key) => `«${key}»`;

describe('InstructionsTab', () => {
  it('renders the bound value and calls onChange as the user types', async () => {
    const onChange = vi.fn();
    render(<InstructionsTab description="Host instructions description" value="" onChange={onChange} />);
    const textarea = screen.getByRole('textbox');
    await userEvent.type(textarea, 'hi');
    expect(onChange).toHaveBeenCalledWith('h');
    expect(onChange).toHaveBeenCalledWith('i');
  });

  it('reports undefined (not an empty string) when the textarea is cleared', async () => {
    const onChange = vi.fn();
    render(<InstructionsTab description="Host instructions description" value="a" onChange={onChange} />);
    const textarea = screen.getByRole('textbox');
    await userEvent.clear(textarea);
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });

  it('reflects the current value', () => {
    render(<InstructionsTab description="Host instructions description" value="Be concise." onChange={() => {}} />);
    expect(screen.getByRole('textbox')).toHaveValue('Be concise.');
    expect(screen.getByText('Host instructions description')).toBeInTheDocument();
  });

  it('keeps five rows and a 5000-character limit', () => {
    render(<InstructionsTab description="Host instructions description" value="" onChange={() => {}} />);
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(textarea.rows).toBe(5);
    expect(textarea.maxLength).toBe(5000);
  });

  it('renders translated copy when mounted under an I18nProvider with a matching dictionary', () => {
    render(
      <I18nProvider dictionaries={{ fr: { 'Custom instructions': 'Instructions personnalisées' } }} initialLocale="fr">
        <InstructionsTab description="Host instructions description" value="" onChange={() => {}} />
      </I18nProvider>,
    );
    expect(screen.getByText('Instructions personnalisées')).toBeInTheDocument();
  });

  it('renders the translator supplied through useTHook', () => {
    render(<InstructionsTab description="Host instructions description" value="" onChange={vi.fn()} useTHook={useQuotingT} />);
    expect(screen.getByText('«Custom instructions»')).toBeInTheDocument();
  });
});
