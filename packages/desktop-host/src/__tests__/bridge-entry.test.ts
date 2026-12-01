import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * @file The universal `./shell/site-presence` entry must stay free of Node
 * built-ins and of relative imports: either would pull `node:*` (or the sidecar and registry modules
 * the root entry re-exports) into a browser build. The scan reads the source so it runs without a build.
 */
const SPECIFIER = /(?:\bfrom|\bimport)\s*\(?\s*['"]([^'"]+)['"]/g;

function importSpecifiers({ source }: { source: string }): string[] {
  return [...source.matchAll(SPECIFIER)].map(match => match[1]!);
}

describe('./shell/site-presence entry', () => {
  const source = readFileSync(new URL('../shell/site-presence.ts', import.meta.url), 'utf8');

  it('imports no node: built-in', () => {
    expect(importSpecifiers({ source }).filter(specifier => specifier.startsWith('node:'))).toEqual([]);
  });

  it('imports no relative module', () => {
    expect(importSpecifiers({ source }).filter(specifier => specifier.startsWith('.'))).toEqual([]);
  });

  it('is published as its own universal entry next to the root entry', () => {
    const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
    expect(manifest.exports['./shell/site-presence']).toEqual({ types: './dist/shell/site-presence.d.ts', import: './dist/shell/site-presence.js', default: './dist/shell/site-presence.js' });
    expect(manifest.jini.entries['./shell/site-presence']).toBe('universal');
    // The unused legacy bridge was retired in w2-107.
    expect(Object.hasOwn(manifest.exports, './bridge')).toBe(false);
    expect(Object.hasOwn(manifest.jini.entries, './bridge')).toBe(false);
  });

  it('the scan sees every import form: static, side-effect, dynamic and re-export', () => {
    const forms = `import a from 'node:fs';\nimport 'node:os';\nconst b = import('./x.js');\nexport * from "../y.js";`;
    expect(importSpecifiers({ source: forms })).toEqual(['node:fs', 'node:os', './x.js', '../y.js']);
  });
});
