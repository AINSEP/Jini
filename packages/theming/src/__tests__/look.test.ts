// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { themeTokens } from '../contract.js';
import { glassTheme } from '../glass.js';
import { applyThemeLook, themeLook } from '../look.js';

const css = ':root { --bg: #ffffff; --fg: #000000; --highlight: #112233; }';

describe('themeLook', () => {
  it('marks nothing for a theme without frame tokens, pictures or layout', () => {
    applyThemeLook(document.documentElement, themeLook({ sheets: [css] }));
    expect(document.documentElement.getAttributeNames().filter(name => name.startsWith('data-'))).toEqual([]);
  });

  it('hands shell.css every theme token it reads', () => {
    const shell = readFileSync(join(import.meta.dirname, '../shell.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const names = (css: string, pattern: RegExp) => new Set([...css.matchAll(pattern)].map(match => match[1]!));
    const own = names(shell, /(--jini-theming-[\w-]+)\s*:/g);
    const read = [...names(shell, /var\((--jini-theming-[\w-]+)/g)].filter(name => !own.has(name));
    const { css: look } = themeLook({ sheets: [], layout: { topbar: 'separate' } });
    expect(read.sort()).toEqual([...names(look, /(--jini-theming-[\w-]+)\s*:/g)].sort());
    const frame = themeTokens.filter(token => token.group === 'Frame').map(token => `--jini-theming-${token.name.slice(2)}`);
    expect(read).toEqual(expect.arrayContaining(frame));
    for (const name of read) expect(look).toContain(`${name}: var(--${name.slice('--jini-theming-'.length)});`);
  });

  it('marks the frame, pictures and layout, then clears them on the next theme', () => {
    const root = document.documentElement;
    applyThemeLook(root, themeLook({ sheets: [glassTheme.css], layout: glassTheme.manifest.layout,
      backdrop: { light: '/day.webp', dark: '/night.webp' } }));
    expect([root.getAttribute('data-shell'), root.getAttribute('data-backdrop'), root.getAttribute('data-nav'),
      root.getAttribute('data-topbar')]).toEqual(['', '', 'pill', 'separate']);
    expect(document.getElementById('jini-theme-look')?.textContent).toContain('--canvas-image: url("/night.webp")');
    applyThemeLook(root, themeLook({ sheets: [css] }));
    expect(root.hasAttribute('data-shell')).toBe(false);
    expect(document.getElementById('jini-theme-look')?.textContent).toBe('');
  });
});

it('restyles the composer only for a theme that sets its tokens', () => {
  expect(themeLook({ sheets: [':root { --bg: #000000; }'] }).css).toBe('');
  expect(themeLook({ sheets: [':root { --placeholder: #777777; }'] }).css).toContain('.jini-composer-input::placeholder');
});
