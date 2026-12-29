import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { defaultAdminTheme } from '../../core/theme/default.js';
import { adminThemeColorKeys } from '../../core/theme/validation.js';

function files(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    if (entry.name === '__tests__' || /\.test\./.test(entry.name)) return [];
    return entry.isDirectory() ? files(file) : /\.(?:ts|tsx|css)$/.test(file) ? [file] : [];
  });
}

it('keeps light/dark CSS defaults identical to the default theme data', () => {
  const css = readFileSync(path.resolve(__dirname, '../../styles/variables.css'), 'utf8');
  for (const scheme of ['light', 'dark'] as const) for (const key of adminThemeColorKeys) {
    const suffix = key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
    expect(css).toContain(`--jini-${suffix}: var(--jini-theme-${scheme}-${suffix}, ${defaultAdminTheme[scheme][key]});`);
  }
  expect(css).not.toContain('prefers-color-scheme');
});

function withoutLegacyFallbackDeclarations(css: string): string {
  // Allow literal fallbacks only in admin.css's legacy aliases, never in component rules.
  return css.replace(/:root, \[data-admin-theme\], \[data-color-scheme\] \{[^}]+\}/, (block) =>
    block.replace(/^[ \t]*--(?!jini-)[\w-]+: var\(--jini-[\w-]+, [^;]+\);$/gm, ''));
}

it('rejects embedded palette and font literals outside the defaults and legacy alias fallbacks', () => {
  // Color-picker options and document content are data; rendered CSS/JSX chrome must use variables.
  for (const file of files(path.resolve(__dirname, '../..')).filter((file) => /\.(?:tsx|css)$/.test(file))) {
    if (file.endsWith('/styles/variables.css')) continue;
    const source = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const checked = file.endsWith('/styles/admin.css') ? withoutLegacyFallbackDeclarations(source) : source;
    expect(checked, file).not.toMatch(/#[\da-f]{3,8}\b|(?:rgba?|hsla?|oklch)\(/i);
    expect(checked, file).not.toMatch(/font(?:Family|\-family)\s*:\s*['"]?(?:ui-monospace|monospace|system-ui|sans-serif)/);
  }
}, 60_000);

it('declares every lightbox paint token in the theme defaults and hides closed dialogs', () => {
  const lightbox = readFileSync(path.resolve(__dirname, '../../styles/lightbox.css'), 'utf8');
  const defaults = readFileSync(path.resolve(__dirname, '../../styles/variables.css'), 'utf8');
  const tokens = [...lightbox.matchAll(/var\((--jini-lightbox-[\w-]+)/g)].map(match => match[1]!);
  const layoutTokens = new Set(['--jini-lightbox-edge', '--jini-lightbox-button', '--jini-lightbox-bar', '--jini-lightbox-media-max-w', '--jini-lightbox-media-max-h']);
  for (const token of tokens.filter(token => !layoutTokens.has(token))) expect(defaults).toContain(`${token}: var(--jini-theme-`);
  expect(lightbox).toMatch(/\.jini-lightbox\s*\{[^}]*display:\s*none;/);
  expect(lightbox).toMatch(/\.jini-lightbox\[open\]\s*\{[^}]*width:\s*100%;[^}]*height:\s*100%;[^}]*display:\s*grid;/);
});

it('inherits the host font when the lightbox is open', () => {
  const lightbox = readFileSync(path.resolve(__dirname, '../../styles/lightbox.css'), 'utf8');
  expect(lightbox).toMatch(/\.jini-lightbox\[open\]\s*\{[^}]*font-family:\s*inherit;/);
});
