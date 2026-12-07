/** L7: a package's CSS reads only the shared theme tokens or its own `--jini-<pkg>-*` namespace, and
 * never `@import`s another Jini package's CSS. The shared token list is names only (no values); until
 * core exports `JINI_THEME_TOKENS`, `scripts/injection-css-tokens.json` is its single source.
 * That list still owns Jini-native names. Portable tokens are scoped to the stylesheets that consume them. */
import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { packageSourceFiles, type SourcePackage } from './package-sources.js';
import type { Finding } from './injection-debt.js';

const RULE = 'L7-css-tokens';
const dialogWeights = ['--weight-body', '--weight-heading', '--weight-strong'];
const designSystemTokens: Readonly<Record<string, readonly string[]>> = {
  'packages/ui/src/features/settings/dialog/styles/settings-dialog.css': dialogWeights,
  'packages/ui/src/features/tabbed-dialog/styles/tabbed-dialog.css': dialogWeights,
  'packages/admin/src/screens/settings/user-interface-settings.css': ['--weight-strong'],
  'packages/theming/src/react/appearance.css': ['--space-2', '--space-3', '--space-4', '--r-sm'],
};

export function loadThemeTokens(required: { root: string }, _optional: Record<string, never> = {}): Set<string> {
  const path = join(required.root, 'scripts', 'injection-css-tokens.json');
  if (!existsSync(path)) return new Set();
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as { tokens?: string[] };
  return new Set(parsed.tokens ?? []);
}

/** Comments may mention var(--x) in prose; only live declarations count. */
const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '');

const DOCK_CSS = 'packages/admin/src/shell/components/AssistantDock/dock.css';
const DESIGN_LENGTH = /^(?:margin|padding|gap|row-gap|column-gap|font-size|border(?:-[\w-]+)?-radius)(?:-[\w-]+)?$/;

/** Keep the dock's design values token-driven without linting geometry or existing theme literals. */
function dockDesignFindings({ css, file }: { css: string; file: string }): Finding[] {
  if (file !== DOCK_CSS) return [];
  const findings: Finding[] = [];
  for (const [, property, value] of css.matchAll(/(?:^|[;{}])\s*([\w-]+)\s*:\s*([^;{}]+)/g)) {
    const hex = value!.match(/#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})(?![\w-])/i);
    const length = DESIGN_LENGTH.test(property!) && value!.match(/-?(?:\d*\.)?\d+px\b/i);
    if (hex) findings.push({ rule: RULE, file, spec: hex[0], kind: 'css-hex', reason: 'use a shared theme color token' });
    if (length) findings.push({ rule: RULE, file, spec: length[0], kind: 'css-px', reason: `use a shared design token for ${property}` });
  }
  return findings;
}

function cssFindings(required: { css: string; file: string; owner: string; tokens: ReadonlySet<string> }): Finding[] {
  const css = stripComments(required.css);
  const found = dockDesignFindings({ css, file: required.file });
  const own = `--jini-${required.owner}-`;
  const base = { rule: RULE, file: required.file };
  const portable = designSystemTokens[required.file] ?? [];
  for (const match of css.matchAll(/var\(\s*(--[\w-]+)/g)) {
    const name = match[1]!;
    if (required.tokens.has(name) || name.startsWith(own) || portable.includes(name)) continue;
    found.push({ ...base, spec: name, kind: 'css-var', reason: `${required.owner} CSS reads ${name}: use a shared theme token or ${own}*` });
  }
  for (const match of css.matchAll(/@import\s+(?:url\(\s*)?["']?(@jini-ai\/[^"')\s]+)/g)) {
    found.push({ ...base, spec: match[1]!, kind: 'css-import', reason: `${required.owner} CSS imports ${match[1]!}: the host imports each package's CSS` });
  }
  return found;
}

export function cssTokenFindings(
  required: { root: string; packages: readonly SourcePackage[]; tokens: ReadonlySet<string> },
  _optional: Record<string, never> = {},
): Finding[] {
  return required.packages.flatMap(pkg => packageSourceFiles({ directory: pkg.directory })
    .filter(file => file.endsWith('.css'))
    .flatMap(filename => cssFindings({
      css: readFileSync(filename, 'utf8'),
      file: relative(required.root, filename).split('\\').join('/'),
      owner: pkg.manifest.name.slice('@jini-ai/'.length),
      tokens: required.tokens,
    })));
}
