import { describe, expect, it } from 'vitest';
import { PLUGIN_UI_HOST_TOKENS, hostTokenAliasesCss } from '../host-token-aliases.js';
import { PluginUiError } from '../../core/plugin-ui/layers.js';
import { scopePluginLookCss } from '../../core/plugin-ui/scope-css.js';

describe('hostTokenAliasesCss', () => {
  it('covers the seven neutral tokens calendar.css reads', () => {
    expect(PLUGIN_UI_HOST_TOKENS).toEqual([
      '--jini-surface', '--jini-text', '--jini-text-muted', '--jini-border', '--jini-accent', '--jini-on-accent', '--jini-font-sans',
    ]);
  });

  it('emits var() aliases in the canonical token order, whatever the input order', () => {
    expect(hostTokenAliasesCss({ aliases: { '--jini-text': '--host-ink', '--jini-surface': '--host-paper' } })).toBe(
      ':root {\n  --jini-surface: var(--host-paper);\n  --jini-text: var(--host-ink);\n}',
    );
  });

  it('stays live through the look sheet: :root becomes :scope and the host token is a var() reference', () => {
    const css = scopePluginLookCss({ css: hostTokenAliasesCss({ aliases: { '--jini-accent': '--host-accent' } }), look: 'match-host' });
    expect(css).toContain(':scope {');
    expect(css).toContain('--jini-accent: var(--host-accent);');
  });

  it('emits only the validated values even when accessed through getters', () => {
    let reads = 0;
    const aliases = { get '--jini-text'(): `--${string}` { return ++reads === 1 ? '--host-ink' : '--unsafe); } body {'; } };
    expect(hostTokenAliasesCss({ aliases })).toBe(':root {\n  --jini-text: var(--host-ink);\n}');
    expect(reads).toBe(1);
  });

  it.each([
    [{}, 'at least one'],
    [{ '--jini-shadow': '--host-shadow' }, 'Unknown plugin UI token'],
    [{ '--jini-text': 'red' }, 'not a custom property name'],
    [{ '--jini-text': 'var(--host-text)' }, 'not a custom property name'],
    [{ '--jini-text': '--host-text; } body { color: red' }, 'not a custom property name'],
    [{ '--jini-text': '--jini-text' }, 'aliases the token to itself'],
  ] satisfies [Record<string, string>, string][])('refuses %j', (aliases, message) => {
    expect(() => hostTokenAliasesCss({ aliases: aliases as never })).toThrow(PluginUiError);
    expect(() => hostTokenAliasesCss({ aliases: aliases as never })).toThrow(message);
  });
});
