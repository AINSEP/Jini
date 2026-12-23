import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(path.resolve(__dirname, '../../styles/header-actions-menu.css'), 'utf8');
const component = readFileSync(path.resolve(__dirname, '../../react/components/HeaderActionsMenu.tsx'), 'utf8');

describe('header actions menu stylesheet', () => {
  it('styles every class the component renders, without outranking a host rule', () => {
    for (const [, name] of component.matchAll(/className(?:="|: ')(jini-header-actions-menu[\w-]*)["']/g)) {
      expect(css).toMatch(new RegExp(`\\.${name}(?![\\w-])`));
    }
    const selectors = css.replace(/\/\*[\s\S]*?\*\//g, '').match(/[^{}]+(?=\{)/g) ?? [];
    expect(selectors.filter((selector) => !selector.trim().startsWith(':where('))).toEqual([]);
  });
});
