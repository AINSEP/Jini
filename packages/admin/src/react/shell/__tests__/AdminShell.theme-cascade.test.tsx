import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { cleanup, render, screen } from '@testing-library/react';
import { applyAdminTheme, defaultAdminTheme, resolveColorScheme } from '@jini-ai/ui/theme';
import { afterEach, expect, it } from 'vitest';
import { AdminKitProvider } from '../../kit.js';
import { fakeAdminKit } from '../../testing-kit.js';
import { AdminShell } from '../AdminShell.js';
import { authenticated, baseFields, ports } from './shell-fixture.js';

const kit = fakeAdminKit({ theme: { applyAdminTheme, defaultAdminTheme, resolveColorScheme } });
const root = document.documentElement;
const environment = { document, target: root, matchMedia: () => ({ matches: false }) };
const resolve = createRequire(import.meta.url).resolve;
const adminCss = readFileSync(resolve('@jini-ai/ui/styles/admin.css'), 'utf8')
  .replace('@import "./variables.css";', () => readFileSync(resolve('@jini-ai/ui/styles/variables.css'), 'utf8'));

afterEach(() => {
  cleanup();
  document.querySelector('style[data-test-jini-css]')?.remove();
  document.querySelector('style[data-test-host-theme]')?.remove();
});

it('lets a host :root stylesheet override the panel color and owns only one theme rule', async () => {
  const theme = { ...defaultAdminTheme, light: { ...defaultAdminTheme.light, surface: '#aabbcc' } };
  const themeMode = 'stylesheet' as const;
  const fieldProps = { ...baseFields(ports()), useHostSession: authenticated(), theme, themeMode, themeEnvironment: environment };
  const jini = document.createElement('style');
  jini.dataset.testJiniCss = '';
  jini.textContent = adminCss;
  const host = document.createElement('style');
  host.dataset.testHostTheme = '';
  // The panel color normally reads the palette input through variables.css. A host must be
  // able to set that input too, not just replace the derived --jini-bg-panel alias.
  host.textContent = ':root { --jini-theme-light-surface: #123456; --jini-bg-panel: #123456; }';
  document.head.append(jini, host);

  const view = render(<AdminKitProvider kit={kit}><AdminShell {...fieldProps} /></AdminKitProvider>);
  await screen.findByRole('heading', { name: 'Overview screen' });

  // jsdom ignores selector specificity for custom properties. The reference-web Chromium
  // regression checks computed colors with this same sheet order and the real admin CSS.
  expect(getComputedStyle(root).getPropertyValue('--jini-bg-panel').trim()).toBe('#123456');
  expect(root.style.getPropertyValue('--jini-theme-light-surface')).toBe('');
  const sheets = document.head.querySelectorAll<HTMLStyleElement>('style[data-jini-admin-theme]');
  expect(sheets).toHaveLength(1);
  expect(host.nextElementSibling).toBe(sheets[0]);
  const rules = sheets[0]?.sheet?.cssRules;
  expect(rules).toHaveLength(1);
  expect((rules?.[0] as CSSStyleRule).selectorText).toBe(':where(:root)');
  expect((rules?.[0] as CSSStyleRule).style.getPropertyValue('--jini-theme-light-surface')).toBe('#aabbcc');

  view.unmount();
  expect(document.head.contains(host)).toBe(true);
  expect(document.head.querySelector('style[data-jini-admin-theme]')).toBeNull();
});
