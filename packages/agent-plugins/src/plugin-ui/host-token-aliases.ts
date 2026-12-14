/**
 * @file Live host-token aliases for plugin UI.
 *
 * A host that already exposes design tokens as custom properties can point the plugin's neutral
 * `--jini-*` names at its own with one `match-host` sheet. The aliases are plain `var()` references,
 * so a host theme change reaches every mounted plugin with no reload, and nothing is read from
 * computed style. Load the result with `controller.addSheet({ look: 'match-host', css })`; the
 * controller rewrites `:root` to `:scope`, so each plugin root gets the aliases and inherits them.
 */
import { PluginUiError } from '../core/plugin-ui/layers.js';

/** The seven neutral tokens `calendar/ui/calendar.css` reads. */
export const PLUGIN_UI_HOST_TOKENS = [
  '--jini-surface', '--jini-text', '--jini-text-muted', '--jini-border', '--jini-accent', '--jini-on-accent', '--jini-font-sans',
] as const;

export type PluginUiHostToken = (typeof PLUGIN_UI_HOST_TOKENS)[number];

/** Each neutral token maps to one host custom property name, for example `--acme-ink`. */
export type HostTokenAliases = Partial<Record<PluginUiHostToken, `--${string}`>>;

const hostTokenNames: ReadonlySet<string> = new Set(PLUGIN_UI_HOST_TOKENS);
const customPropertyName = /^--[A-Za-z0-9_-]+$/;

function assertHostToken(value: string): asserts value is `--${string}` {
  if (!customPropertyName.test(value)) {
    throw new PluginUiError(`Host token ${JSON.stringify(value.slice(0, 40))} is not a custom property name: use -- followed by letters, digits, "-" or "_".`);
  }
}

/**
 * Build a `:root` sheet aliasing the plugin's neutral tokens to the host's own custom properties.
 * @param required.aliases At least one of the seven `--jini-*` tokens, each mapped to a host `--token`.
 * @complexity O(k) for k aliases.
 */
export function hostTokenAliasesCss(required: { aliases: HostTokenAliases }, _optional: Record<string, never> = {}): string {
  const { aliases } = required;
  const entries = Object.entries(aliases);
  if (entries.length === 0) throw new PluginUiError('hostTokenAliasesCss needs at least one alias.');
  for (const [name, value] of entries) {
    if (!hostTokenNames.has(name)) {
      throw new PluginUiError(`Unknown plugin UI token ${JSON.stringify(name.slice(0, 40))}: use one of ${PLUGIN_UI_HOST_TOKENS.join(', ')}.`);
    }
    if (typeof value !== 'string') throw new PluginUiError(`Host token for ${name} must be a custom property name.`);
    assertHostToken(value);
    if (value === name) throw new PluginUiError(`Host token for ${name} cannot be ${name} itself: that aliases the token to itself.`);
  }
  const checked = new Map<string, string>(entries);
  const lines = PLUGIN_UI_HOST_TOKENS
    .filter(name => checked.has(name))
    .map(name => `  ${name}: var(${checked.get(name)});`);
  return `:root {\n${lines.join('\n')}\n}`;
}
