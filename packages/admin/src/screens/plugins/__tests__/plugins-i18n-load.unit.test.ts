import { expect, it } from 'vitest';
import { loadPluginsDictionary } from '../plugins-i18n-load.js';

it('loads locale-specific plugin copy and preserves the common and source-key fallbacks', async () => {
  const { t } = await loadPluginsDictionary({ locale: 'es', commonDictionary: { es: { Save: 'Guardar' } }, productName: 'Example' });
  expect(t({ locale: 'es', key: 'Signed in' })).toBe('Sesión iniciada');
  expect(t({ locale: 'es', key: 'Save' })).toBe('Guardar');
  expect(t({ locale: 'fr', key: 'Signed in' })).toBe('Signed in');
});
