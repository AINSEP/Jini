import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('exposes the structural reference stylesheet as an opt-in export', () => {
  const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  expect(manifest.exports['./react/styles/reference.css']).toBe('./dist/react/styles/reference.css');
  expect(manifest.jini.entries['./react/styles/reference.css']).toBe('browser');
  const css = readFileSync(new URL('../react/styles/reference.css', import.meta.url), 'utf8');
  expect(css).toContain('Not applied by default');
  expect(css).toContain('exported for opt-in use');
  expect(css).toContain('.jini-chat-pane__controls');
  expect(css).toContain('.jini-chat-pane__drop-target');
});
