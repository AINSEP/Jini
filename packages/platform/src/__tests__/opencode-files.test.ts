import { expect, it } from 'vitest';
import { selectOpenCodeFiles } from '../installer/index.js';

const build = (name: string) => `app/node_modules/opencode-${name}/bin/opencode`;
const files = [
  'app/main.js', 'app/node_modules/opencode-ai/package.json', 'app/node_modules/opencode-ai/bin/opencode.exe',
  build('linux-x64'), build('linux-x64-baseline'), build('linux-x64-baseline-musl'),
  build('darwin-arm64'), 'app\\node_modules\\opencode-windows-x64-baseline\\bin\\opencode.exe',
];

it.each([
  [{ platform: 'linux', arch: 'x64' }, 4],
  [{ platform: 'linux', arch: 'x64', libc: 'musl' }, 5],
  [{ platform: 'darwin', arch: 'arm64' }, 6],
  [{ platform: 'win32', arch: 'x64' }, 7],
] as const)('keeps the target build and launcher manifest for %o', (target, index) => {
  expect(selectOpenCodeFiles({ files, target })).toEqual([files[0], files[1], files[index]]);
});

it('detects incomplete and ambiguous app manifests', () => {
  const target = { platform: 'linux', arch: 'x64' } as const;
  expect(() => selectOpenCodeFiles({ files: [build('linux-x64')], target })).toThrow(/found 0/);
  expect(() => selectOpenCodeFiles({ files: [...files, 'other/' + files[4]], target })).toThrow(/found 2/);
});
