import { expect, it } from 'vitest';
import { defaultAdminTheme } from '../../core/theme/default.js';
import { renderAdminThemeVariables } from '../../core/theme/stylesheet.js';
import type { ColorScheme } from '../../core/theme/types.js';

it('gives an isolated preview concrete values from the same theme data', () => {
  const css = renderAdminThemeVariables({ theme: defaultAdminTheme }, { colorScheme: 'dark' });
  expect(css).toContain(`--jini-bg:${defaultAdminTheme.dark.bg};`);
  expect(css).toContain(`--jini-danger:${defaultAdminTheme.dark.danger};`);
  expect(css).toContain(`--jini-font-body:${defaultAdminTheme.fonts.body};`);
  expect(css).toContain('color-scheme:dark;');
  expect(() => renderAdminThemeVariables({ theme: { ...defaultAdminTheme, fonts: { body: '</style>', heading: 'system-ui' } } })).toThrow(TypeError);
});


it('fills an omitted mono font and radius from the default theme, and refuses an unresolved color scheme', () => {
  const { mono: _mono, ...fonts } = defaultAdminTheme.fonts;
  const { radius: _radius, ...theme } = defaultAdminTheme;
  const css = renderAdminThemeVariables({ theme: { ...theme, fonts } });
  expect(css).toContain(`--jini-font-mono:${defaultAdminTheme.fonts.mono};`);
  expect(css).toContain(`--jini-radius:${defaultAdminTheme.radius};`);
  expect(css.startsWith(':root{color-scheme:light;')).toBe(true);
  // An untyped persisted preference ('system') must be resolved to light/dark before an isolated
  // preview is rendered; the runtime check is the only guard for such a value.
  const persisted = 'system' as unknown as ColorScheme;
  expect(() => renderAdminThemeVariables({ theme: defaultAdminTheme }, { colorScheme: persisted })).toThrow('Invalid resolved color scheme');
});
