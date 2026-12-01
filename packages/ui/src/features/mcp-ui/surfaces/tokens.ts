import type { SurfaceTokenName } from '@jini-ai/core/contracts/cards';
export type { SurfaceTokenName } from '@jini-ai/core/contracts/cards';
import { defaultAdminTheme } from '../../../core/theme/default.js';

/**
 * @module features/mcp-ui/surfaces/tokens
 *
 * The design tokens every generated surface declares, and the reason they are declared *in the
 * document* rather than referenced from a stylesheet.
 *
 * A surface renders in a sandboxed, opaque-origin iframe with no network and no shared stylesheet.
 * An undeclared custom property there does not fall back to a host value — there is no host value
 * to fall back to — it resolves to nothing, and the declaration using it is dropped. So a token
 * referenced but not declared is not a degraded style, it is an invisible one: text with no color,
 * a button with no background. {@link renderTokenBlock} exists so every surface's first `<style>`
 * tag declares the complete set, always, and `var(--x, fallback)` is reserved for values that are
 * genuinely optional rather than used as insurance against this failure.
 *
 * The derived tokens below are `color-mix()` expressions over the base tokens rather than second
 * color literals. That is what makes the palette reskinnable: overriding `--jini-mcpui-accent`
 * alone moves the accent, its hover state, its focus ring, and its tinted background together,
 * because all four resolve through it.
 *
 * The sandbox cannot inherit the host's CSS. These names are a document adapter of
 * defaultAdminTheme; the React host forwards the active theme into every surface it mounts
 * (`host-theme.ts`), and a builder's `tokens` overrides outrank that.
 *
 */

/**
 * The base palette, radius scale, and font stack.
 *
 * Font stacks are system-only and always will be: a sandboxed iframe has no network, so an
 * `@import` or a `<link>` to a web font is a request that cannot be made, and the surface would
 * render in whatever the engine falls back to after a delay.
 */
export const SURFACE_TOKENS = {
  '--jini-mcpui-bg': defaultAdminTheme.light.bg,
  '--jini-mcpui-panel': defaultAdminTheme.light.surface,
  '--jini-mcpui-border': defaultAdminTheme.light.border,
  '--jini-mcpui-border-strong': defaultAdminTheme.light.border,
  '--jini-mcpui-text': defaultAdminTheme.light.text,
  '--jini-mcpui-text-strong': defaultAdminTheme.light.text,
  '--jini-mcpui-text-muted': defaultAdminTheme.light.muted,
  '--jini-mcpui-text-soft': defaultAdminTheme.light.muted,
  '--jini-mcpui-text-faint': defaultAdminTheme.light.muted,
  '--jini-mcpui-accent': defaultAdminTheme.light.primary,
  '--jini-mcpui-accent-strong': defaultAdminTheme.light.primary,
  // Text on an accent fill — the host's primary ink, so a card's primary button reads like the host's own.
  '--jini-mcpui-accent-ink': defaultAdminTheme.light.primaryInk,
  // Desaturated and earthy, in the same family as the accent rather than a saturated pure red — a
  // destructive action should read as serious, not as an alarm the eye learns to discount.
  '--jini-mcpui-danger': defaultAdminTheme.light.danger,
  '--jini-mcpui-radius-xs': '4px',
  '--jini-mcpui-radius-sm': '6px',
  '--jini-mcpui-radius-md': '8px',
  '--jini-mcpui-radius-lg': '10px',
  '--jini-mcpui-radius-xl': '12px',
  '--jini-mcpui-radius-pill': '999px',
  '--jini-mcpui-font':
    defaultAdminTheme.fonts.body,
  '--jini-mcpui-font-mono': defaultAdminTheme.fonts.mono!,
} as const;

/**
 * Tokens computed from the base set. Never overridable, by design — a caller that could override
 * `--jini-mcpui-danger-strong` independently could also desynchronize it from `--jini-mcpui-danger`,
 * which is the exact failure this indirection removes.
 */
const DERIVED_TOKENS: Readonly<Record<string, string>> = {
  '--jini-mcpui-accent-hover': 'color-mix(in srgb, var(--jini-mcpui-accent) 88%, var(--jini-mcpui-text))',
  '--jini-mcpui-accent-tint': 'color-mix(in srgb, var(--jini-mcpui-accent) 10%, transparent)',
  '--jini-mcpui-accent-ring': 'color-mix(in srgb, var(--jini-mcpui-accent) 35%, transparent)',
  '--jini-mcpui-danger-hover': 'color-mix(in srgb, var(--jini-mcpui-danger) 88%, var(--jini-mcpui-text))',
  '--jini-mcpui-danger-tint': 'color-mix(in srgb, var(--jini-mcpui-danger) 10%, transparent)',
  '--jini-mcpui-danger-ring': 'color-mix(in srgb, var(--jini-mcpui-danger) 35%, transparent)',
  '--jini-mcpui-surface-shadow': '0 1px 2px color-mix(in srgb, var(--jini-mcpui-text) 8%, transparent)',
};

/** Render the default palette and explicit overrides; live host themes arrive through host-theme.ts.
 * Overrides use a stronger selector so card colors keep precedence over host colors.
 * @complexity O(n) in the number of tokens. */
export function renderTokenBlock(
  overrides: Partial<Record<SurfaceTokenName, string>> = {},
): string {
  const declare = (entries: readonly (readonly [string, string])[]): string =>
    entries.map(([name, value]) => `  ${name}: ${value};`).join('\n');
  const notOverridden = ([name]: readonly [string, string]): boolean => !(name in overrides);

  const light = declare([
    ...Object.entries(SURFACE_TOKENS).filter(notOverridden),
    ...Object.entries(DERIVED_TOKENS),
  ]);
  // Overrides get their own, more specific rule so they outrank the host theme's plain `:root` rule
  // (`host-theme.ts`) in both schemes: a card that chose its own colors keeps them.
  const overrideEntries = Object.entries(overrides);
  const overrideBlock = overrideEntries.length === 0 ? '' : `\n:root:root {\n${declare(overrideEntries)}\n}`;
  return `:root {\n${light}\n}${overrideBlock}`;
}
