import { createRoot } from 'react-dom/client';
import { Select } from '@jini-ai/ui/admin-widgets';
import { UiKitProvider } from '@jini-ai/ui/react-kit';
import { fakeUiKit } from '@jini-ai/ui/react/testing';
import { applyAdminTheme, defaultAdminTheme, resolveColorScheme } from '@jini-ai/ui/theme';
import { AdminShell } from '../../../packages/admin/src/react/shell/AdminShell.js';
import type { AdminShellHostProps } from '../../../packages/admin/src/react/shell/types.js';
import { AdminKitProvider } from '../../../packages/admin/src/react/kit.js';
import { fakeAdminKit } from '../../../packages/admin/src/react/testing-kit.js';
import adminCss from '../../../packages/ui/src/styles/admin.css?inline';

const base = document.createElement('style');
base.textContent = adminCss;
document.head.prepend(base);

const props: AdminShellHostProps = {
  apiBase: '/api', workspace: {}, adminBase: '/', defaultPanelId: 'home', railStorageKey: 'test-rail', title: 'Admin',
  theme: { ...defaultAdminTheme, light: { ...defaultAdminTheme.light, surface: '#aabbcc' } },
  themeMode: new URLSearchParams(window.location.search).has('inline') ? 'inline' : 'stylesheet',
  themeEnvironment: { document, target: document.documentElement, matchMedia: (query) => window.matchMedia(query) },
  colorScheme: 'light',
  useHostSession: () => ({
    state: { status: 'authenticated', session: { user: { id: 'test', username: 'test' }, effectivePermissions: ['*'] } },
    refresh: async () => {}, logout: async () => {},
  }),
  navigation: { readRoute: () => '/', subscribe: () => () => {}, navigate: () => {}, installLinkInterceptor: () => () => {} },
  slots: { login: () => null },
  labels: {
    navigation: 'Navigation', openNavigation: 'Open', closeNavigation: 'Close', skipToContent: 'Skip',
    loading: 'Loading', sessionError: 'Error', retry: 'Retry', expandSidebar: 'Expand', collapseSidebar: 'Collapse', soon: 'Soon',
  },
  panels: [{ id: 'home', description: 'Home', render: () => (
    <Select aria-label="Example" id="theme-test-select" options={[{ value: 'one', label: 'One' }]} value="one" onChange={() => {}} />
  ) }],
};

const kit = fakeAdminKit({ theme: { applyAdminTheme, defaultAdminTheme, resolveColorScheme } });
createRoot(document.getElementById('root')!).render(
  <UiKitProvider kit={fakeUiKit}><AdminKitProvider kit={kit}><AdminShell {...props} /></AdminKitProvider></UiKitProvider>,
);
