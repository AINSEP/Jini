import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { compile } from 'tailwindcss';
import type { StyleGuide } from '../slides.js';
import type { SlideFailure as DocumentFailure } from './slide-ports.js';

const require = createRequire(import.meta.url);
const stacks: Record<StyleGuide['fonts']['body'], string> = {
  'DM Sans': "'DM Sans', ui-sans-serif, system-ui, sans-serif",
  'Space Grotesk': "'Space Grotesk', ui-sans-serif, system-ui, sans-serif",
  'System Sans': "ui-sans-serif, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
  'System Serif': "ui-serif, 'New York', Georgia, Cambria, serif",
  'System Rounded': "ui-rounded, 'SF Pro Rounded', -apple-system, system-ui, sans-serif",
  Mono: "ui-monospace, SFMono-Regular, Menlo, monospace",
};
const fontFiles: Partial<Record<StyleGuide['fonts']['body'], () => string>> = {
  'DM Sans': () => require.resolve('@fontsource-variable/dm-sans/files/dm-sans-latin-wght-normal.woff2'),
  'Space Grotesk': () => require.resolve('@fontsource-variable/space-grotesk/files/space-grotesk-latin-wght-normal.woff2'),
};

let base: Promise<string> | undefined;
const fonts = new Map<string, Promise<string>>();

function tailwindSource() {
  base ??= readFile(require.resolve('tailwindcss/index.css'), 'utf8');
  return base;
}

function fontFace(name: StyleGuide['fonts']['body'], report?: DocumentFailure) {
  const file = fontFiles[name];
  if (!file) return Promise.resolve('');
  let face = fonts.get(name);
  if (!face) {
    face = Promise.resolve().then(file).then((path) => readFile(path)).then((bytes) => `@font-face{font-family:'${name}';font-style:normal;font-display:block;` +
      `font-weight:100 900;src:url(data:font/woff2;base64,${bytes.toString('base64')}) format('woff2');}`).catch((error: unknown) => { report?.({ operation: 'slides.font.read', error }); return ''; });
    fonts.set(name, face);
  }
  return face;
}

/** Style guide tokens become Tailwind utilities, for example bg-primary, text-ink, font-display and rounded-card. */
function themeCss(style: StyleGuide) {
  const { colors, radius, spacing } = style;
  return `@theme {
  --color-primary: ${colors.primary}; --color-accent: ${colors.accent}; --color-canvas: ${colors.background};
  --color-surface: ${colors.surface}; --color-ink: ${colors.ink}; --color-muted: ${colors.muted}; --color-line: ${colors.border};
  --font-display: ${stacks[style.fonts.display]}; --font-body: ${stacks[style.fonts.body]};
  --default-font-family: ${stacks[style.fonts.body]};
  --radius-card: ${radius}px; --radius-control: ${Math.round(radius * 0.6)}px; --radius-pill: 999px;
  --spacing: ${spacing / 16}rem;
}`;
}

/** Collects class-like tokens from the markup; Tailwind ignores the tokens that are not utilities. */
function candidates(html: string) {
  const tokens = new Set<string>();
  for (const match of html.matchAll(/\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/giu)) {
    for (const token of (match[1] ?? match[2] ?? '').split(/\s+/u)) if (token) tokens.add(token);
  }
  return [...tokens];
}

export async function compileSlideCss(html: string | readonly string[], style: StyleGuide, report?: DocumentFailure) {
  const source = await tailwindSource();
  const compiler = await compile(`${source}\n${themeCss(style)}`, { base: '/' });
  const pages = typeof html === 'string' ? [html] : html;
  const css = compiler.build(pages.flatMap(candidates));
  const faces = await Promise.all([...new Set([style.fonts.display, style.fonts.body])].map((name) => fontFace(name, report)));
  return faces.join('') + css + `body{background:${style.colors.background};color:${style.colors.ink};}`;
}
