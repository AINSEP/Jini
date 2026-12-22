import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('maps host surfaces onto the two hover greys in light mode only', () => {
  const css = readFileSync(new URL('../src/spreadsheets/univer.css', import.meta.url), 'utf8');
  const rules = css.split('}').filter((rule) => /--univer-gray-[12]00:/.test(rule));
  expect(rules).toHaveLength(1);
  expect(rules[0]).toContain(':not([data-color-scheme="dark"])');
});
