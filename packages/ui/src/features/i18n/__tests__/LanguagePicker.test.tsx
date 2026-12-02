import type { ButtonHTMLAttributes } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { LOCALES } from '@jini-ai/core/text';
import { LanguagePicker, I18nProvider, SETTINGS_DIALOG_DICTIONARIES } from '../index.js';

const kit = {
  Button: (props: ButtonHTMLAttributes<HTMLButtonElement>) => <button {...props} data-kit="host" />,
  Icon: () => <span data-testid="selected" />,
};

describe('LanguagePicker', () => {
  it('uses the injected kit, marks selection, and emits the selected code', () => {
    const onChange = vi.fn();
    render(<LanguagePicker locales={LOCALES} value="en" onChange={onChange} kit={kit} />);
    const english = screen.getByRole('radio', { name: /English/ });
    expect(english.getAttribute('aria-checked')).toBe('true');
    expect(english.tabIndex).toBe(0);
    expect(english.getAttribute('data-kit')).toBe('host');
    expect(screen.getAllByTestId('selected')).toHaveLength(1);
    fireEvent.click(screen.getByRole('radio', { name: /Español/ }));
    expect(onChange).toHaveBeenCalledWith('es');
    expect(screen.getByText('العربية').getAttribute('dir')).toBe('rtl');
  });

  it.each(LOCALES)('localizes the accessible group name in $code', ({ code }) => {
    render(<I18nProvider initialLocale={code} dictionaries={SETTINGS_DIALOG_DICTIONARIES} syncDocumentAttributes={false}>
      <LanguagePicker locales={LOCALES} value={code} onChange={() => {}} kit={kit} />
    </I18nProvider>);
    const dictionary = SETTINGS_DIALOG_DICTIONARIES[code];
    expect(screen.getByRole('radiogroup').getAttribute('aria-label')).toBe(dictionary?.Language);
    expect(dictionary?.Language?.trim()).toBeTruthy();
  });

  it.each([
    ['ltr', 'ArrowRight', 'es'], ['ltr', 'ArrowLeft', 'bn'],
    ['rtl', 'ArrowRight', 'bn'], ['rtl', 'ArrowLeft', 'es'],
    ['ltr', 'ArrowDown', 'es'], ['rtl', 'ArrowUp', 'bn'],
    ['ltr', 'End', 'bn'], ['rtl', 'Home', 'en'],
  ] as const)('moves focus and selection for %s %s', (dir, key, expected) => {
    const onChange = vi.fn();
    render(<LanguagePicker locales={LOCALES} value="en" onChange={onChange} kit={kit} dir={dir} />);
    fireEvent.keyDown(screen.getByRole('radio', { name: /English/ }), { key });
    expect(onChange).toHaveBeenCalledWith(expected);
    expect(document.activeElement?.textContent).toContain(expected);
  });

  it('uses the first tile as the tab stop for an unknown value and leaves other keys alone', () => {
    const onChange = vi.fn();
    render(<LanguagePicker locales={LOCALES} value="unknown" onChange={onChange} kit={kit} />);
    expect(screen.getByRole('radio', { name: /English/ }).tabIndex).toBe(0);
    fireEvent.keyDown(screen.getByRole('radio', { name: /English/ }), { key: 'Tab' });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('follows controlled value updates and inherits RTL from the provider', () => {
    const view = render(<I18nProvider initialLocale="ar" syncDocumentAttributes={false}>
      <LanguagePicker locales={LOCALES} value="en" onChange={() => {}} kit={kit} />
    </I18nProvider>);
    expect(screen.getByRole('radiogroup').parentElement?.getAttribute('dir')).toBe('rtl');
    view.rerender(<I18nProvider initialLocale="ar" syncDocumentAttributes={false}>
      <LanguagePicker locales={LOCALES} value="es" onChange={() => {}} kit={kit} />
    </I18nProvider>);
    expect(screen.getByRole('radio', { name: /Español/ }).tabIndex).toBe(0);
    expect(screen.getByRole('radio', { name: /English/ }).tabIndex).toBe(-1);
  });

  it('handles an empty inventory without exposing an invalid radio', () => {
    render(<LanguagePicker locales={[]} value="en" onChange={() => {}} kit={kit} />);
    expect(screen.queryAllByRole('radio')).toEqual([]);
  });
});
