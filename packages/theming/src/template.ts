/** A starting point for a new theme: every token in the contract, explained, with a given theme's values. */
import { themeTokens, type ThemeToken } from './contract.js';
import { splitThemeCss } from './css.js';
import { effectiveTokens, exportPackage, type LookOptions, type ThemePackage } from './package.js';

export type ThemeTemplateOptions = LookOptions & { name?: string; description?: string };

// A comment must not end early, and theme CSS refuses these characters anywhere.
const commentText = (text: string): string => text.replace(/\*\//g, '* /').replace(/[<\\]/g, '');

function tokenLine({ name, description, required }: ThemeToken, value: string | undefined): string {
  const note = (required ? 'Required. ' : '') + commentText(description);
  return value === undefined ? `  /* ${name}: ; ${note} */` : `  ${name}: ${value}; /* ${note} */`;
}

function rootLines(contract: readonly ThemeToken[], values: ReadonlyMap<string, string>): string[] {
  const groups = [...new Set(contract.map(item => item.group))];
  return groups.flatMap(group => ['', `  /* ${commentText(group)} */`,
    ...contract.filter(item => item.group === group).map(item => tokenLine(item, values.get(item.name)))]);
}

/**
 * Build manifest.json and a commented theme.css from the sheets of an existing theme, base first.
 * A token the theme leaves out is written as a comment for the author to fill in.
 */
export function templatePackage(sheets: readonly string[], options: ThemeTemplateOptions = {}): ThemePackage {
  const { name = 'My theme', description = 'One sentence on how it looks.', tokenContract = themeTokens } = options;
  const light = effectiveTokens(sheets, 'light', options);
  const dark = effectiveTokens(sheets, 'dark', options);
  const darkLines = darkOverrides(tokenContract, dark, light);
  const css = [
    '/* theme.css: only custom properties (--tokens), in these three blocks. Required tokens say so; the rest are optional. */',
    ...sheets.flatMap(sheet => splitThemeCss(sheet, options).imports),
    ':root {' + rootLines(tokenContract, light).join('\n') + '\n}',
    ':root[data-color-scheme="light"] {\n  /* Light-only overrides, if any. */\n}',
    ':root[data-color-scheme="dark"] {\n' + darkLines.join('\n') + '\n}',
  ].join('\n\n') + '\n';
  const { manifest } = exportPackage({ name, description, sheets: [css], look: { font: 'theme', accent: null } }, options);
  return { manifest, css };
}

function darkOverrides(tokens: readonly ThemeToken[], dark: ReadonlyMap<string, string>, light: ReadonlyMap<string, string>): string[] {
  return tokens.filter(item => dark.has(item.name) && dark.get(item.name) !== light.get(item.name))
    .map(item => `  ${item.name}: ${dark.get(item.name)};`);
}
