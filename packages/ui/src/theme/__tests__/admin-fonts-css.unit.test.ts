// @vitest-environment node
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const admin = readFileSync(new URL('../../styles/admin.css', import.meta.url), 'utf8');
const variables = readFileSync(new URL('../../styles/variables.css', import.meta.url), 'utf8');

it('sets neutral admin type defaults and inherits them on native kit buttons', () => {
  expect(variables).toMatch(/--jini-font-sans:\s*var\(--jini-font-body,\s*system-ui,\s*sans-serif\)/);
  expect(variables).toMatch(/--jini-font-ui:\s*var\(--jini-font-sans\)/);
  expect(variables).toMatch(/--jini-font-display:\s*var\(--jini-font-heading\)/);
  expect(admin).toMatch(/\.jini-admin-layout\s*\{[^}]*font-family:\s*var\(--jini-font-ui\)[^}]*font-weight:\s*400\b/);
  expect(admin).toMatch(/\.jini-admin-layout :is\(h1, h2, h3, h4, h5, h6\)\s*\{[^}]*font-family:\s*var\(--jini-font-heading\)[^}]*font-weight:\s*500\b/);
  expect(admin).toMatch(/\.jini-btn\s*\{[^}]*\bfont:\s*inherit\b/);
  expect(admin).toMatch(/\.jini-ui-tab-bar-item\s*\{[^}]*font-weight:\s*500\b/);
});
