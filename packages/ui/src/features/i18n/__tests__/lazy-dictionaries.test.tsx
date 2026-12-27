// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { I18nProvider, useI18n } from '../context.js';

function Message() {
  const { t, setLocale } = useI18n();
  return <button onClick={() => setLocale('fr')}>{t('greeting')}</button>;
}

it('loads the selected dictionary and uses English as fallback while a different locale loads', async () => {
  const dictionaries = { en: { greeting: 'Hello' } };
  const es = vi.fn(async () => ({ greeting: 'Hola' }));
  const fr = vi.fn(async () => ({ greeting: 'Bonjour' }));
  const de = vi.fn(async () => ({ greeting: 'Hallo' }));
  render(<I18nProvider dictionaries={dictionaries} dictionaryLoaders={{ es, fr, de }} initialLocale="es"><Message /></I18nProvider>);
  expect(screen.getByRole('button', { name: 'Hello' })).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: 'Hola' }));
  expect(screen.getByRole('button', { name: 'Hello' })).toBeTruthy();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Bonjour' })).toBeTruthy());
  expect(es).toHaveBeenCalledTimes(1);
  expect(fr).toHaveBeenCalledTimes(1);
  expect(de).not.toHaveBeenCalled();
});
