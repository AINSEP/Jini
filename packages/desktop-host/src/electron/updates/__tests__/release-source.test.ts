import { expect, it, vi } from 'vitest';
import { createRepositoryReleaseSource } from '../index.js';

function release(tag_name: string, draft = false, prerelease = false) {
  return { tag_name, draft, prerelease };
}

const listReleases = async () => [
  release('other-v99.0.0'), release('tool-v9.0.0', true), release('tool-v6.0.0', false, true),
  release('tool-v7.0.0-beta.1'), release('tool-v1.9.0'), release('tool-v1.10.0'),
  release('tool-v1.2.0'), release('tool-vnext'), release('subtool-v20.0.0'),
];

it.each([
  [{}, '1.10.0'],
  [{ includeDrafts: true }, '9.0.0'],
  [{ includePrereleases: true }, '7.0.0-beta.1'],
] as const)('selects only the highest eligible version for %j', async (options, version) => {
  const useRelease = vi.fn();
  const source = createRepositoryReleaseSource({ tagPrefix: 'tool-v', listReleases, useRelease }, options);
  expect(await source.selectFeed()).toBe(true);
  expect(useRelease).toHaveBeenCalledExactlyOnceWith({ tag: 'tool-v' + version, version });
});

it('does not configure an unrelated feed', async () => {
  const useRelease = vi.fn();
  const source = createRepositoryReleaseSource({ tagPrefix: 'missing-v', listReleases, useRelease });
  expect(await source.selectFeed()).toBe(false);
  expect(useRelease).not.toHaveBeenCalled();
});
