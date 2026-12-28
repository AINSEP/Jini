import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { expandManifest } from '../../../../../scripts/lib/exports-map.mjs';

const root = new URL('../../../', import.meta.url);
// The published map uses wildcard patterns; write it out subpath by subpath to read one entry.
const manifest = expandManifest(JSON.parse(readFileSync(new URL('package.json', root), 'utf8')), new URL('package.json', root));

it.each([
  ['./browser/shell-navigation', 'browser/shell-navigation', 'browser'],
  ['./shell/lib/durable-run-subscription', 'shell/lib/durable-run-subscription', 'browser'],
])('publishes %s with declarations, ESM and matching runtime metadata', (subpath, target, runtime) => {
  expect(manifest.exports[subpath]).toEqual({
    types: `./dist/${target}.d.ts`,
    import: `./dist/${target}.js`,
    default: `./dist/${target}.js`,
  });
  expect(manifest.jini.entries[subpath]).toBe(runtime);
  expect(existsSync(new URL(`src/${target}.ts`, root))).toBe(true);
});

it('preserves the original package entry points', () => {
  for (const [subpath, target, runtime] of [
    ['.', 'core/index', 'universal'],
    ['./core', 'core/index', 'universal'],
    ['./browser', 'browser/index', 'browser'],
    ['./react', 'react/index', 'browser'],
  ] satisfies ReadonlyArray<readonly [string, string, string]>) {
    expect(manifest.exports[subpath]).toEqual({
      types: `./dist/${target}.d.ts`,
      import: `./dist/${target}.js`,
      default: `./dist/${target}.js`,
    });
    expect(manifest.jini.entries[subpath]).toBe(runtime);
  }
});
