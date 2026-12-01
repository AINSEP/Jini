import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

describe('package integration', () => {
  test('all published entry points have matching runtime metadata and source barrels', () => {
    const packageRoot = new URL('../../', import.meta.url);
    const manifest = JSON.parse(readFileSync(new URL('package.json', packageRoot), 'utf8')) as {
      exports: Record<string, { types: string; import: string; default: string }>;
      jini: { entries: Record<string, string> };
    };
    expect(manifest.jini.entries).toEqual({
      '.': 'universal', './html': 'universal', './html/node': 'node',
    });
    expect(Object.keys(manifest.exports).sort()).toEqual(Object.keys(manifest.jini.entries).sort());
    for (const [entry, conditions] of Object.entries(manifest.exports)) {
      const stem = entry === '.' ? 'html/index' : `${entry.slice(2)}/index`;
      expect(conditions).toEqual({
        types: `./dist/${stem}.d.ts`, import: `./dist/${stem}.js`, default: `./dist/${stem}.js`,
      });
      expect(existsSync(new URL(`src/${stem}.ts`, packageRoot))).toBe(true);
    }
  });
});
