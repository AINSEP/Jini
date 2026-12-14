import { describe, expect, it } from 'vitest';
import { splitCssRules, stripCssComments } from '../../core/plugin-ui/css-rules.js';
import { PLUGIN_UI_LAYER_ORDER, PluginUiError } from '../../core/plugin-ui/layers.js';
import { scopePluginCss, scopePluginLookCss, scopePluginVendorCss } from '../../core/plugin-ui/scope-css.js';

const plugin = (css: string, source?: string) => scopePluginCss({ css, pluginId: 'calendar' }, source ? { source } : {});
const pluginScope = '@scope ([data-jini-plugin="calendar"]:not([data-jini-look="custom"])) to ([data-jini-plugin]) {';

describe('splitCssRules', () => {
  it('keeps braces, semicolons and parentheses inside strings, comments and url() out of rule boundaries', () => {
    const css = `.a[title="{;}"] { content: '}' } /* { */ .b { background: url(data:image/png;base64,AA==) }`;
    expect(splitCssRules(css)).toEqual([
      { prelude: '.a[title="{;}"]', block: " content: '}' " },
      { prelude: '.b', block: ' background: url(data:image/png;base64,AA==) ' },
    ]);
  });

  it('reads statements, nested blocks and comment-only tails', () => {
    expect(splitCssRules('@layer a, b; @media (x) { .a { color: red } } /* end */')).toEqual([
      { prelude: '@layer a, b' },
      { prelude: '@media (x)', block: ' .a { color: red } ' },
    ]);
  });

  it.each([
    ['.a { color: red', 'it has a block without its closing "}"'],
    ['.a { color: red } }', 'it has a "}" without its opening "{"'],
    ['.a { color: red } .b', 'it ends with a rule that has no block or closing ";"'],
    ['.a { content: "x }', 'it has an unterminated string'],
    ['.a { color: red } /* x', 'it has an unterminated comment'],
  ])('refuses %j because %s', (css, reason) => {
    expect(() => splitCssRules(css)).toThrow(reason);
  });

  it('strips comments but keeps comment-like text inside strings', () => {
    expect(stripCssComments('a/* x */b "/* y */"')).toBe('a b "/* y */"');
  });
});

describe('scopePluginCss', () => {
  it('declares the layer order, then layers and scopes the rules to the plugin roots', () => {
    expect(plugin('.jini-calendar { color: red }')).toBe(
      `${PLUGIN_UI_LAYER_ORDER}\n@layer jini-plugin {\n${pluginScope}\n.jini-calendar { color: red }\n}\n}\n`,
    );
  });

  it('rewrites :root to :scope in selectors, but not inside quoted attribute values or longer names', () => {
    const css = plugin(':root, :ROOT .a { --x: 1 } [title=":root"] { color: red } :root-like { color: blue }');
    expect(css).toContain(':scope, :scope .a { --x: 1 }');
    expect(css).toContain('[title=":root"] { color: red }');
    expect(css).toContain(':root-like { color: blue }');
  });

  it('hoists rules that cannot sit inside @scope into the layer, ahead of the scoped rules', () => {
    const css = plugin([
      '@charset "utf-8";',
      '@font-face { font-family: Cal; src: local(Cal) }',
      '@keyframes cal-pulse { from { opacity: 0 } to { opacity: 1 } }',
      '@-webkit-keyframes cal-pulse { to { opacity: 1 } }',
      '@property --cal-size { syntax: "<length>"; inherits: true; initial-value: 0px }',
      '@layer parts;',
      '.a { animation: cal-pulse 1s }',
    ].join('\n'));
    const scopeAt = css.indexOf(pluginScope);
    for (const hoisted of ['@font-face {', '@keyframes cal-pulse {', '@-webkit-keyframes cal-pulse {', '@property --cal-size {', '@layer parts;']) {
      expect(css.indexOf(hoisted)).toBeGreaterThan(css.indexOf('@layer jini-plugin {'));
      expect(css.indexOf(hoisted)).toBeLessThan(scopeAt);
    }
    expect(css).not.toContain('@charset');
    expect(css.indexOf('.a { animation: cal-pulse 1s }')).toBeGreaterThan(scopeAt);
  });

  it('keeps group rules inside the scope and rewrites :root within them', () => {
    const css = plugin('@media (min-width: 40rem) { :root { --gap: 2px } @supports (display: grid) { .g { display: grid } } } @container cal (width < 20rem) { .a { order: 1 } }');
    expect(css).toContain(`${pluginScope}\n@media (min-width: 40rem) {\n:scope { --gap: 2px }\n@supports (display: grid) {\n.g { display: grid }\n}\n}\n@container cal (width < 20rem) {\n.a { order: 1 }\n}\n}`);
  });

  it('drops stray declarations that would otherwise land on the scope root', () => {
    expect(plugin('color: red; .a { color: blue }')).not.toContain('color: red');
  });

  it.each([
    ["@import 'more.css';", '@import cannot be scoped to the plugin root; list each stylesheet in the fragment\'s data-assets instead'],
    ['@namespace svg url(http://www.w3.org/2000/svg);', '@namespace cannot appear inside @layer or @scope'],
    ['@page { margin: 0 }', '@page would style every printed page, not the plugin root'],
    ['@media print { @font-face { font-family: X } }', '@font-face inside another rule cannot be scoped; move it to the top level'],
    ['@media print { @keyframes k { to { opacity: 1 } } }', '@keyframes inside another rule cannot be scoped; move it to the top level'],
    ['@document url(x) { .a { color: red } }', '@document is not supported in plugin UI stylesheets'],
  ])('refuses %j with a specific message naming the stylesheet', (css, reason) => {
    expect(() => plugin(css, 'ui/calendar.css')).toThrow(new PluginUiError(`Plugin stylesheet ui/calendar.css refused: ${reason}.`));
  });

  it('refuses unbalanced stylesheets and names the stylesheet only when given', () => {
    expect(() => plugin('.a {')).toThrow('Plugin stylesheet refused: it has a block without its closing "}".');
  });

  it('refuses an id that cannot be quoted into the root selector', () => {
    expect(() => scopePluginCss({ css: '', pluginId: 'a"] *, [x="' })).toThrow(PluginUiError);
  });
});

describe('scopePluginLookCss', () => {
  it.each([
    ['match-host', 'host-match'],
    ['own+overrides', 'overrides'],
    ['custom', 'custom'],
  ] as const)('puts %s sheets in the %s layer, scoped to roots showing that look', (look, layer) => {
    const css = scopePluginLookCss({ css: 'button { border-radius: 9px }', look });
    expect(css).toBe(
      `${PLUGIN_UI_LAYER_ORDER}\n@layer ${layer} {\n@scope ([data-jini-plugin][data-jini-look="${look}"]) to ([data-jini-plugin]) {\nbutton { border-radius: 9px }\n}\n}\n`,
    );
  });

  it('limits a sheet to one plugin when asked', () => {
    expect(scopePluginLookCss({ css: '.a { color: red }', look: 'custom' }, { pluginId: 'calendar' }))
      .toContain('@scope ([data-jini-plugin="calendar"][data-jini-look="custom"]) to ([data-jini-plugin])');
  });

  it('refuses the own look and unknown looks', () => {
    expect(() => scopePluginLookCss({ css: '', look: 'own' as never })).toThrow('The own look has no extra sheets');
    expect(() => scopePluginLookCss({ css: '', look: 'loud' as never })).toThrow('Unknown plugin UI look "loud": use one of own, match-host, own+overrides, custom.');
  });
});

describe('scopePluginVendorCss', () => {
  it('puts vendor CSS in the jini-plugin.vendor sub-layer, under the plugin root scope', () => {
    expect(scopePluginVendorCss({ css: '.fc { color: red }', pluginId: 'calendar' })).toBe(
      `${PLUGIN_UI_LAYER_ORDER}\n@layer jini-plugin.vendor {\n${pluginScope}\n.fc { color: red }\n}\n}\n`,
    );
  });
});
