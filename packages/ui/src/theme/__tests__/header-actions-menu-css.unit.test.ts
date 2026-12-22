import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../../styles/header-actions-menu.css', import.meta.url), 'utf8');
const component = readFileSync(new URL('../../react/components/HeaderActionsMenu.tsx', import.meta.url), 'utf8');

describe('header actions menu stylesheet', () => {
  it('styles every class the component renders, without outranking a host rule', () => {
    for (const [, name] of component.matchAll(/className="(jini-header-actions-menu[\w-]*)"/g)) {
      expect(css).toMatch(new RegExp(`\\.${name}(?![\\w-])`));
    }
    const selectors = css.replace(/\/\*[\s\S]*?\*\//g, '').match(/[^{}]+(?=\{)/g) ?? [];
    expect(selectors.filter((selector) => !selector.trim().startsWith(':where('))).toEqual([]);
  });
});
