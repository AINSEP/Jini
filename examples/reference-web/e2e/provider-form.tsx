import { createRoot } from 'react-dom/client';
import { buildPluginCredentialForm } from '@jini-ai/ui/mcp-ui/credential-card';
import { buildFormSurface } from '@jini-ai/ui/mcp-ui/surfaces';
import { McpUiHost } from '@jini-ai/ui/mcp-ui';
import { fetchWithTimeout } from '@jini-ai/platform/fetch-with-timeout';

const endpoint = new URL('/provider', location.href).href;
const form = buildPluginCredentialForm({
  app: { appName: 'Playground', appVersion: '1' },
  card: {
    providerId: 'sample', title: 'Connect fixture', label: 'Fixture key',
    category: 'general', baseUrl: 'https://example.invalid',
  },
});
const { resource } = buildFormSurface({ ...form, toolName: 'save_fixture', uri: 'ui://fixture/key' });
const status = await fetchWithTimeout({ url: endpoint, timeoutMs: 5000 });
createRoot(document.getElementById('root')!).render(<>
  <output>{await status.text()}</output>
  <McpUiHost title={resource.uri} html={resource.text} toolName="save_fixture"
    sandboxProxyUrl={new URL('/sandbox_proxy.html', location.href)}
    onToolCall={async call => {
      const response = await fetchWithTimeout({ url: endpoint, timeoutMs: 5000 },
        { init: { method: 'POST', body: JSON.stringify(call.arguments) } });
      if (!response.ok) throw new Error('The fixture rejected the key');
      return { delivered: true };
    }} />
</>);
