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
import { CssRefusal, splitCssRules, type CssRule } from './css-rules.js';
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
const rootPseudo = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|:root(?![\w-])/gi;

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

// A declaration outside any rule is ignored by browsers at the top level but would apply to the
// root inside @scope, so it is dropped to keep the stylesheet's meaning.
function scopedRule(rule: CssRule, nested: boolean): string {
  const name = atName(rule.prelude);
  if (!name) return rule.block === undefined ? '' : `${rootToScope(rule.prelude)} {${rule.block}}`;
  if (name === '@layer' && rule.block === undefined) return `${rule.prelude};`;
  if (!groups.has(name) || rule.block === undefined) throw refusal(name, nested);
  return `${rule.prelude} {\n${splitCssRules(rule.block).map(child => scopedRule(child, true)).join('\n')}\n}`;
}

function wrap(input: { css: string; layer: string; scope: string }): string {
  const hoisted: string[] = [];
  const scoped: string[] = [];
  for (const rule of splitCssRules(input.css)) {
    const name = atName(rule.prelude);
    if (name === '@charset') continue;
    if (name && hoistable.test(name) && rule.block !== undefined) hoisted.push(`${rule.prelude} {${rule.block}}`);
    else if (name === '@layer' && rule.block === undefined) hoisted.push(`${rule.prelude};`);
    else scoped.push(scopedRule(rule, false));
  }
  const limit = pluginUiRootSelector();
  return `${PLUGIN_UI_LAYER_ORDER}\n@layer ${input.layer} {\n${hoisted.map(text => text + '\n').join('')}`
    + `@scope (${input.scope}) to (${limit}) {\n${scoped.filter(Boolean).join('\n')}\n}\n}\n`;
}

function ownScope(pluginId: string): string {
  assertPluginUiId(pluginId);
  return `${pluginUiRootSelector(pluginId)}:not([${PLUGIN_UI_LOOK_ATTRIBUTE}="custom"])`;
}

function wrapOrRefuse(input: { css: string; layer: string; scope: string }, source: string | undefined): string {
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
 * @complexity O(n) in css length.
 */
export function scopePluginCss(required: { css: string; pluginId: string }, optional: { source?: string } = {}): string {
  const { css, pluginId } = required;
  return wrapOrRefuse({ css, layer: 'jini-plugin', scope: ownScope(pluginId) }, optional.source);
}

/**
 * Scope third-party CSS a plugin depends on (for example a library's injected `<style>`) to the
 * plugin's roots in the `jini-plugin.vendor` sub-layer, below the plugin's own rules.
 * @complexity O(n) in css length.
 */
export function scopePluginVendorCss(required: { css: string; pluginId: string }, optional: { source?: string } = {}): string {
  const { css, pluginId } = required;
  return wrapOrRefuse({ css, layer: PLUGIN_UI_VENDOR_LAYER, scope: ownScope(pluginId) }, optional.source);
}

/**
 * Scope a host-supplied sheet to roots showing `look`, in that look's layer: `match-host` →
 * `host-match`, `own+overrides` → `overrides`, `custom` → `custom`.
 * @param optional.pluginId Limit the sheet to one plugin's roots; by default it applies to every plugin.
 * @complexity O(n) in css length.
 */
export function scopePluginLookCss(
  required: { css: string; look: PluginUiSheetLook },
  optional: { pluginId?: string; source?: string } = {},
): string {
  const { css, look } = required;
  assertPluginUiLook(look);
  if (look === ('own' as string)) throw new PluginUiError('The own look has no extra sheets: register sheets for match-host, own+overrides or custom.');
  const scope = `${pluginUiRootSelector(optional.pluginId)}[${PLUGIN_UI_LOOK_ATTRIBUTE}="${look}"]`;
  return wrapOrRefuse({ css, layer: PLUGIN_UI_LOOK_LAYERS[look], scope }, optional.source);
}
