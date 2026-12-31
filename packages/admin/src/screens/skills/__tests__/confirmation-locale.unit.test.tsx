// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

vi.mock('../../../core/i18n-common.js', () => { throw new Error('Loaded all common languages'); });
vi.mock('../skills-page-dictionary.js', () => { throw new Error('Loaded the full Skills page'); });

it('loads the confirmation without pulling every language into the dock', async () => {
  await import('../SkillInstallConfirmation.js');
  const { useConfirmationCopy } = await import('../../../locales/confirmation-copy.hooks.js');
  const { result, rerender } = renderHook((locale: string) => useConfirmationCopy(locale), { initialProps: 'es' });
  expect(result.current('Install skill')).toBe('Install skill');
  await waitFor(() => expect(result.current('Install skill')).toBe('Instalar habilidad'));
  expect(result.current('Cancel')).toBe('Cancelar');
  rerender('fr');
  expect(result.current('Cancel')).toBe('Cancel');
  await waitFor(() => expect(result.current('Cancel')).toBe('Annuler'));
  rerender('en');
  expect(result.current('Install skill')).toBe('Install skill');
});
