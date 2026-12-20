import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('publishes the plain Office entry points without legacy aliases or a root entry', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

  expect(manifest.exports).toMatchObject({
    './slides': {
      types: './dist/slides.d.ts',
      import: './dist/slides.js',
      default: './dist/slides.js',
    },
    './spreadsheets': {
      types: './dist/spreadsheets.d.ts',
      import: './dist/spreadsheets.js',
      default: './dist/spreadsheets.js',
    },
  });
  expect(manifest.exports['.']).toBeUndefined();
  expect(manifest.exports['./deck']).toBeUndefined();
  expect(manifest.exports['./workbook']).toBeUndefined();
});
