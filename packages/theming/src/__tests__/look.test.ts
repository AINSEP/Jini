// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { glassTheme } from '../glass.js';
import { applyThemeLook, themeLook } from '../look.js';

const css = ':root { --bg: #ffffff; --fg: #000000; --highlight: #112233; }';

describe('themeLook', () => {
  it('marks nothing for a theme without frame tokens, pictures or layout', () => {
    applyThemeLook(document.documentElement, themeLook({ sheets: [css] }));
    expect(document.documentElement.getAttributeNames().filter(name => name.startsWith('data-'))).toEqual([]);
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
