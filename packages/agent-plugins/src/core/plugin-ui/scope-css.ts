/**
 * @file Wrap a stylesheet so it applies only inside matching plugin UI roots, in its cascade layer:
 *
 *   @layer host-base, jini-plugin, host-match, overrides, custom;
 *   @layer jini-plugin {
 *     <@font-face, @keyframes, @property … hoisted here: they cannot sit inside @scope>
 *     @scope ([data-jini-plugin="<id>"]:not([data-jini-look="custom"])) to ([data-jini-plugin]) { … }
 *   }
 *
 * The layer makes plugin rules beat the host's `@layer host-base` element rules whatever their
 * specificity. `@scope` keeps the rules from leaking out, and the `to (…)` limit keeps them out of a
 * different plugin mounted inside this one. Inside `@scope` a selector without `:scope` matches only
 * descendants of the root, so `:root` is rewritten to `:scope` and plugin tokens still reach the
 * whole fragment. Names declared by hoisted rules (keyframes, font families, custom properties) stay
 * document-wide; prefix them per plugin.
 */
import { CssRefusal, splitCssRules, splitSelectorList, hasNestedStyle, type CssRule } from './css-rules.js';
import {
  PLUGIN_UI_LAYER_ORDER, PLUGIN_UI_LOOK_ATTRIBUTE, PLUGIN_UI_LOOK_LAYERS, PLUGIN_UI_VENDOR_LAYER, PluginUiError,
  assertPluginUiId, assertPluginUiLook, pluginUiRootSelector, type PluginUiSheetLook,
} from './layers.js';

const hoistable = /^@(?:-webkit-)?(?:font-face|keyframes|property|counter-style|font-palette-values|font-feature-values)$/;
const groups: ReadonlySet<string> = new Set(['@media', '@supports', '@container', '@layer', '@starting-style', '@scope']);
const refusals: Readonly<Record<string, string>> = {
  '@import': '@import cannot be scoped to the plugin root; list each stylesheet in the fragment\'s data-assets instead',
  '@namespace': '@namespace cannot appear inside @layer or @scope',
  '@page': '@page would style every printed page, not the plugin root',
};
// Quoted strings are matched first so an attribute value such as [title=":root"] is left alone.
const rootPseudo = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|:(?:root|scope)(?![\w-])/gi;
const leadingCombinator = /^[>+~]/;
const trailingCombinator = /[>+~]\s*$/;

function atName(prelude: string): string | undefined {
  return /^@[\w-]+/.exec(prelude)?.[0].toLowerCase();
}

function refusal(name: string, nested: boolean): CssRefusal {
  if (nested && hoistable.test(name)) return new CssRefusal(`${name} inside another rule cannot be scoped; move it to the top level`);
  return new CssRefusal(refusals[name] ?? `${name} is not supported in plugin UI stylesheets`);
}

function rootToScope(selector: string): string {
  return selector.replace(rootPseudo, match => (match.startsWith(':') ? ':scope' : match));
}

/**
 * Prefix one selector with the root selector. `:root` and `:scope` become the prefix itself;
 * every other selector becomes a descendant of it. Unlike `@scope`, a descendant prefix also
 * reaches a different plugin mounted inside this one, so nested mounts share the outer styles.
 */
function prefixSelector(selector: string, prefix: string): string {
  if (!selector) throw new CssRefusal('it has an empty selector');
  if (leadingCombinator.test(selector)) throw new CssRefusal(`the selector ${JSON.stringify(selector.slice(0, 40))} starts with a combinator and cannot be prefixed`);
  if (trailingCombinator.test(selector)) throw new CssRefusal(`the selector ${JSON.stringify(selector.slice(0, 40))} ends with a combinator and cannot be prefixed`);
  if (selector.includes('&')) throw new CssRefusal('a nested selector "&" cannot be prefixed');
  // A reference inside :not() or :is() cannot anchor the whole selector. Only a leading
  // root pseudo can replace the prefix, and only its child or descendant can follow it.
  const root = /^:(?:root|scope)(?![\w-])/i.exec(selector);
  const rewritten = selector.replace(rootPseudo, match => match.startsWith(':') ? prefix : match);
  if (!root) return `${prefix} ${rewritten}`;
  const tail = selector.slice(root[0].length);
  if (/^\s*[+~]|^[^\s>]/.test(tail)) throw new CssRefusal('a prefixed root may only select itself or its descendants');
  return rewritten;
}

function prefixSelectorList(selectorList: string, prefix: string): string {
  return splitSelectorList(selectorList).map(selector => prefixSelector(selector.trim(), prefix)).join(', ');
}

function styleRule(rule: CssRule, prefix: string | undefined): string {
  if (rule.block === undefined) return '';
  if (prefix && hasNestedStyle(rule.block)) throw new CssRefusal('nested rules cannot be prefixed');
  const selector = prefix ? prefixSelectorList(rule.prelude, prefix) : rootToScope(rule.prelude);
  return `${selector} {${rule.block}}`;
}

// A declaration outside any rule is ignored by browsers at the top level but would apply to the
// root inside @scope, so it is dropped to keep the stylesheet's meaning.
function scopedRule(rule: CssRule, nested: boolean, prefix?: string): string {
  const name = atName(rule.prelude);
  if (!name) return styleRule(rule, prefix);
  if (name === '@layer' && rule.block === undefined) return `${rule.prelude};`;
  if (prefix && name === '@scope') throw new CssRefusal('@scope cannot be used with the selector-prefix fallback');
  if (!groups.has(name) || rule.block === undefined) throw refusal(name, nested);
  return `${rule.prelude} {\n${splitCssRules(rule.block).map(child => scopedRule(child, true, prefix)).join('\n')}\n}`;
}

interface SheetInput {
  css: string;
  layer: string;
  scope: string;
  prefix: string | undefined;
}

function wrap(input: SheetInput): string {
  const { prefix } = input;
  const hoisted: string[] = [];
  const scoped: string[] = [];
  for (const rule of splitCssRules(input.css)) {
    const name = atName(rule.prelude);
    if (name === '@charset') continue;
    if (name && hoistable.test(name) && rule.block !== undefined) hoisted.push(`${rule.prelude} {${rule.block}}`);
    else if (name === '@layer' && rule.block === undefined) hoisted.push(`${rule.prelude};`);
    else scoped.push(scopedRule(rule, false, prefix));
  }
  const body = prefix
    ? scoped.filter(Boolean).join('\n')
    : `@scope (${input.scope}) to (${pluginUiRootSelector()}) {\n${scoped.filter(Boolean).join('\n')}\n}`;
  return `${PLUGIN_UI_LAYER_ORDER}\n@layer ${input.layer} {\n${hoisted.map(text => text + '\n').join('')}${body}\n}\n`;
}

function ownScope(pluginId: string): string {
  assertPluginUiId(pluginId);
  return `${pluginUiRootSelector(pluginId)}:not([${PLUGIN_UI_LOOK_ATTRIBUTE}="custom"])`;
}

function wrapOrRefuse(input: SheetInput, source: string | undefined): string {
  try {
    return wrap(input);
  } catch (error) {
    if (!(error instanceof CssRefusal)) throw error;
    throw new PluginUiError(`${source ? `Plugin stylesheet ${source}` : 'Plugin stylesheet'} refused: ${error.message}.`);
  }
}

/**
 * Scope a plugin's own stylesheet to its roots in the `jini-plugin` layer. Roots whose look is
 * `custom` skip it.
 * @param optional.source The asset path, named in refusal messages.
 * @param optional.selectorPrefix Prefix every selector instead of using `@scope`, for browsers
 * without CSSScopeRule. Nested plugin mounts then share the outer styles.
 * @complexity O(n) in css length.
 */
export function scopePluginCss(required: { css: string; pluginId: string }, optional: { source?: string; selectorPrefix?: boolean } = {}): string {
  const { css, pluginId } = required;
  const scope = ownScope(pluginId);
  return wrapOrRefuse({ css, layer: 'jini-plugin', scope, prefix: optional.selectorPrefix ? scope : undefined }, optional.source);
}

/**
 * Scope third-party CSS a plugin depends on (for example a library's injected `<style>`) to the
 * plugin's roots in the `jini-plugin.vendor` sub-layer, below the plugin's own rules.
 * @param optional.selectorPrefix Prefix every selector instead of using `@scope`.
 * @complexity O(n) in css length.
 */
export function scopePluginVendorCss(required: { css: string; pluginId: string }, optional: { source?: string; selectorPrefix?: boolean } = {}): string {
  const { css, pluginId } = required;
  const scope = ownScope(pluginId);
  return wrapOrRefuse({ css, layer: PLUGIN_UI_VENDOR_LAYER, scope, prefix: optional.selectorPrefix ? scope : undefined }, optional.source);
}

/**
 * Scope a host-supplied sheet to roots showing `look`, in that look's layer: `match-host` →
 * `host-match`, `own+overrides` → `overrides`, `custom` → `custom`.
 * @param optional.pluginId Limit the sheet to one plugin's roots; by default it applies to every plugin.
 * @param optional.selectorPrefix Prefix every selector instead of using `@scope`.
 * @complexity O(n) in css length.
 */
export function scopePluginLookCss(
  required: { css: string; look: PluginUiSheetLook },
  optional: { pluginId?: string; source?: string; selectorPrefix?: boolean } = {},
): string {
  const { css, look } = required;
  assertPluginUiLook(look);
  if (look === ('own' as string)) throw new PluginUiError('The own look has no extra sheets: register sheets for match-host, own+overrides or custom.');
  const scope = `${pluginUiRootSelector(optional.pluginId)}[${PLUGIN_UI_LOOK_ATTRIBUTE}="${look}"]`;
  return wrapOrRefuse({ css, layer: PLUGIN_UI_LOOK_LAYERS[look], scope, prefix: optional.selectorPrefix ? scope : undefined }, optional.source);
}
