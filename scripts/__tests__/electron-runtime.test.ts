import { readFileSync } from 'node:fs';

import { minVersion, satisfies } from 'semver';
import { expect, it } from 'vitest';

const supported = '>=45.8.2';

it('resolves only supported Electron releases in the workspace lockfile', () => {
  const lockfile = readFileSync(new URL('../../pnpm-lock.yaml', import.meta.url), 'utf8');
  const versions = [...lockfile.matchAll(/^  electron@([^:\s]+):$/gm)].map(match => match[1]!);
  expect(versions.length).toBeGreaterThan(0);
  expect(versions.filter(version => !satisfies(version, supported))).toEqual([]);
});

it.each([
  ['examples/reference-desktop', 'devDependencies'],
  ['packages/devops', 'peerDependencies'],
  ['packages/office', 'devDependencies'],
  ['packages/office', 'peerDependencies'],
  ['packages/voice', 'devDependencies'],
  ['packages/voice', 'peerDependencies'],
])('uses a supported Electron release in %s %s', (workspace, dependencies) => {
  const manifestPath = new URL(`../../${workspace}/package.json`, import.meta.url);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const minimum = minVersion(manifest[dependencies].electron);
  expect(minimum && satisfies(minimum.version, supported)).toBe(true);
});
