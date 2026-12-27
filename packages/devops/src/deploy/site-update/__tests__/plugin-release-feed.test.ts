import { expect, it, vi } from 'vitest';
import type { DeployOpsModule, DeployOpsRegistry } from '../../ops-contracts.js';
import { createDeployOpsReleaseFeed } from '../plugin-release-feed.js';

it('reads through the active plugin and gives it only the cancellable read port', async () => {
  const settings = { platform: 'store', target: 'team/releases' };
  const get = vi.fn(async () => ({ status: 200, text: 'Release' }));
  const { signal } = new AbortController();
  const latestRelease: NonNullable<DeployOpsModule['latestRelease']> = async (reader, input) => {
    expect(Object.keys(reader)).toEqual(['get']);
    expect(input).toEqual({ target: settings.target });
    const result = await reader.get('https://releases.example.com/latest');
    return { version: '2.0.0', notes: result.text };
  };
  const module: DeployOpsModule = { latestRelease, status: vi.fn(), logs: vi.fn() };
  const registry: DeployOpsRegistry = {
    list: () => [],
    refusals: [],
    get: vi.fn().mockReturnValueOnce({ module }),
  };
  const feed = createDeployOpsReleaseFeed({ ...settings, loadRegistry: async () => registry, reader: { get } });
  await expect(feed.latestRelease({}, { signal })).resolves.toEqual({ version: '2.0.0', notes: 'Release' });
  expect(registry.get).toHaveBeenCalledWith(settings.platform);
  expect(get).toHaveBeenCalledExactlyOnceWith('https://releases.example.com/latest', { signal });
  await expect(feed.latestRelease({})).rejects.toThrow('The configured release feed is unavailable.');
});
