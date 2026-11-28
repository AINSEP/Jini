import { expect, it, vi } from 'vitest';
import { checkAgentPluginAccessToken } from '../token-sign-in.js';

it('BUG J-B24: returns unavailable when the token probe rejects', async () => {
  const probe = vi.fn(async () => { throw new Error('socket closed'); });
  const probeUrl = 'https://provider.example/probe';
  const result = checkAgentPluginAccessToken({
    input: { pluginId: 'demo', token: 'tok-a' },
    deps: {
      workspaceId: 'w', credentials: { probe }, tokenValidator: { assertToken: () => {} },
      resolveInstalledPlugin: async (id) => id === 'demo' ? { servers: {
        demo: { type: 'streamable-http', url: 'https://provider.example/mcp', tokenAuth: { helpUrl: 'https://provider.example/tokens', probeUrl } },
      } } : null,
    },
  });
  await expect(result).resolves.toBe('unavailable');
  expect(probe).toHaveBeenCalledExactlyOnceWith({ probeUrl, token: 'tok-a' });
});
