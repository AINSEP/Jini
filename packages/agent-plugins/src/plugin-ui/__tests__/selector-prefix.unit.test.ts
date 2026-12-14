import { describe, expect, it } from 'vitest';
import { scopePluginCss, scopePluginLookCss, scopePluginVendorCss } from '../../core/plugin-ui/scope-css.js';
import { hasCssScopeSupport } from '../css-scope-support.js';

const prefix = '[data-jini-plugin="calendar"]:not([data-jini-look="custom"])';
const plugin = (css: string) => scopePluginCss({ css, pluginId: 'calendar' }, { selectorPrefix: true });

describe('selector-prefix fallback', () => {
  it('prefixes every selector, including :root and :scope, and never emits @scope', () => {
    const css = plugin(':root { --x: 1 } :scope > .a, .b .c { color: red }');
    expect(css).toContain(`${prefix} { --x: 1 }`);
    expect(css).toContain(`${prefix} > .a, ${prefix} .b .c { color: red }`);
    expect(css).not.toContain('@scope');
    expect(css).not.toContain('to (');
  });

  it('leaves the default @scope output unchanged', () => {
    const css = scopePluginCss({ css: ':root { --x: 1 }', pluginId: 'calendar' });
    expect(css).toContain('@scope ([data-jini-plugin="calendar"]:not([data-jini-look="custom"])) to ([data-jini-plugin])');
    expect(css).toContain(':scope { --x: 1 }');
  });

  it('keeps quoted strings, attribute values and functional selector commas intact', () => {
    const css = plugin('[title="a, b"]:is(.x, .y), .z { color: red }');
    expect(css).toContain(`${prefix} [title="a, b"]:is(.x, .y), ${prefix} .z { color: red }`);
  });

  it('prefixes selectors inside grouping at-rules and leaves hoisted rules alone', () => {
    const css = plugin('@font-face { font-family: X }\n@media (min-width: 1px) { :root { --a: 1 } .b { color: red } }');
    expect(css).toContain('@font-face { font-family: X }');
    expect(css).toContain(`@media (min-width: 1px) {\n${prefix} { --a: 1 }\n${prefix} .b { color: red }\n}`);
  });

  it('prefixes vendor and look sheets with their own scope', () => {
    const vendor = scopePluginVendorCss({ css: '.fc { color: red }', pluginId: 'calendar' }, { selectorPrefix: true });
    expect(vendor).toContain(`@layer jini-plugin.vendor {\n${prefix} .fc { color: red }`);
    const look = scopePluginLookCss({ css: 'button { color: red }', look: 'match-host' }, { selectorPrefix: true });
    expect(look).toContain('@layer host-match {\n[data-jini-plugin][data-jini-look="match-host"] button { color: red }');
  });

  it('keeps the prefix outside functional root tests', () => {
    expect(plugin(':is(:root, .other), .x:not(:scope) { display: none }')).toContain(
      `${prefix} :is(${prefix}, .other), ${prefix} .x:not(${prefix}) { display: none }`,
    );
  });

  it.each([
    [':root + .outside { color: red }', 'only select itself or its descendants'],
    [':scope ~ .outside { color: red }', 'only select itself or its descendants'],
    [':root { & + .outside { color: red } }', 'nested rules cannot be prefixed'],
    ['> .a { color: red }', 'starts with a combinator'],
    ['.a > { color: red }', 'ends with a combinator'],
    ['& .a { color: red }', 'nested selector "&" cannot be prefixed'],
    ['@scope (.a) { .b { color: red } }', '@scope cannot be used with the selector-prefix fallback'],
    ['.a, { color: red }', 'empty selector'],
  ])('refuses %j', (css, reason) => {
    expect(() => plugin(css)).toThrow(reason);
  });

  it('reports @scope support from the realm', () => {
    expect(hasCssScopeSupport({})).toBe(false);
    expect(hasCssScopeSupport({ view: { CSSScopeRule: class {} } as never })).toBe(true);
  });
});
