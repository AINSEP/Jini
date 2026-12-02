import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
it('publishes each neutral admin entry with universal runtime metadata', () => {
  const manifest = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'));
  for (const entry of ['request-ports', 'request-auth']) {
    expect(manifest.exports[`./admin/${entry}`]).toEqual({ types: `./dist/admin/${entry}.d.ts`, import: `./dist/admin/${entry}.js`, default: `./dist/admin/${entry}.js` });
    expect(manifest.jini.entries[`./admin/${entry}`]).toBe('universal');
  }
});
