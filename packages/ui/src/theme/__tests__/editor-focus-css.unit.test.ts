// @vitest-environment node
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('gives keyboard focus an outline on labelled editor inputs, selects and text areas', () => {
  const css = readFileSync(new URL('../../styles/admin.css', import.meta.url), 'utf8');
  const selector = '.jini-admin-content :is(.a11y-label-wrap, .jini-a11y-label-wrap, .jini-menu-page-link-label) > :is(input, select, textarea):focus-visible';
  const rule = css.split(selector)[1]?.split('}')[0];
  expect(rule).toContain('outline: 2px solid');
  expect(rule).toContain('outline-offset: 2px');
});
