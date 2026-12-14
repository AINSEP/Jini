import { describe, expect, it } from 'vitest';
import { diagnoseHostCss } from '../host-css-diagnostic.js';

describe('diagnoseHostCss', () => {
  it('reports bare element and .jini-* selectors, including inside @media and selector lists', () => {
    const css = [
      'button { color: red }',
      '.jini-calendar h2, .card { margin: 0 }',
      '@media (min-width: 40rem) { ul li { padding: 0 } .panel { color: blue } }',
    ].join('\n');
    expect(diagnoseHostCss({ css })).toEqual([
      { selector: 'button', kind: 'element' },
      { selector: '.jini-calendar h2', kind: 'jini-class' },
      { selector: 'ul li', kind: 'element' },
    ]);
  });

  it('ignores layered rules, keyframes, strings, attributes and unrelated classes', () => {
    const css = [
      '@layer host-base { button { color: red } .jini-x { color: blue } }',
      '@media (min-width: 1px) { @layer host-base { h2 { margin: 0 } } }',
      '@keyframes pulse { from { opacity: 0 } to { opacity: 1 } }',
      '[title="button"] { color: green }',
      '[class=".jini-x"] { color: green }',
      '.card[data-kind="button"] { color: black }',
      '.card { color: black }',
      ':root { --host-token: 1px }',
    ].join('\n');
    expect(diagnoseHostCss({ css })).toEqual([]);
  });

  it('reports each selector once and keeps grouping at-rules transparent', () => {
    const css = '@supports (display: grid) { button { color: red } button { color: blue } } @scope (.card) { h2 { margin: 0 } }';
    expect(diagnoseHostCss({ css })).toEqual([
      { selector: 'button', kind: 'element' },
      { selector: 'h2', kind: 'element' },
    ]);
  });

  it('returns nothing for empty or declaration-only css, and refuses unbalanced css', () => {
    expect(diagnoseHostCss({ css: '' })).toEqual([]);
    expect(diagnoseHostCss({ css: 'color: red; --x: 1;' })).toEqual([]);
    expect(() => diagnoseHostCss({ css: 'button { color: red' })).toThrow('block without its closing "}"');
  });
});
