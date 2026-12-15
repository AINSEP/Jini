import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { DATA_TABLE_STYLES, ensureDataTableStyles } from '../table-styles.js';

const read = (relative: string): string => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');
const marker = 'style[data-jini-data-table-styles]';

describe('the one dashboard-table stylesheet', () => {
  afterEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('ships the injectable copy byte-for-byte equal to data-table.css (rerun scripts/generate-data-table-styles.mjs)', () => {
    expect(DATA_TABLE_STYLES).toBe(read('../data-table.css'));
    expect(read('../styles.css')).toMatch(/@import\s+"\.\/data-table\.css";/);
  });

  it('keeps the [hidden] attribute effective on the frame and pagination despite their display rules', () => {
    expect(DATA_TABLE_STYLES).toMatch(/\.jini-ui-data-table-frame\[hidden\],\s*\.jini-ui-data-table-pagination\[hidden\]\s*\{\s*display:\s*none;\s*\}/);
  });

  it('takes every colour from tokens, with light and dark following the theme', () => {
    const withoutComments = DATA_TABLE_STYLES.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(withoutComments).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|oklch\(/);
    expect(withoutComments).toContain('--jini-ui-table-c-bg: var(--jini-ui-table-bg, var(--jini-bg));');
    expect(withoutComments).toContain('--jini-ui-table-c-header: color-mix(in srgb, var(--jini-ui-table-c-text) 3.5%, var(--jini-ui-table-c-bg));');
    expect(withoutComments).toContain('--jini-ui-table-c-border: var(--jini-ui-table-border, var(--jini-border));');
  });

  it('injects once into the document head, first, so host stylesheets still win', () => {
    const hostSheet = document.createElement('style');
    hostSheet.textContent = '.host {}';
    document.head.append(hostSheet);
    const frame = document.createElement('div');
    document.body.append(frame);
    ensureDataTableStyles({ node: frame });
    ensureDataTableStyles({ node: frame });
    const injected = document.head.querySelectorAll(marker);
    expect(injected).toHaveLength(1);
    expect(document.head.firstElementChild).toBe(injected[0]);
    expect(injected[0]!.textContent).toBe(DATA_TABLE_STYLES);
  });

  it('refreshes a stale injected copy left by an older build instead of adding a second one', () => {
    const stale = document.createElement('style');
    stale.setAttribute('data-jini-data-table-styles', 'true');
    stale.textContent = '.old {}';
    document.head.append(stale);
    ensureDataTableStyles({ node: document.body });
    expect(document.head.querySelectorAll(marker)).toHaveLength(1);
    expect(stale.textContent).toBe(DATA_TABLE_STYLES);
  });

  it('injects into the shadow root a table renders in, where document styles cannot reach', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const frame = document.createElement('div');
    shadow.append(frame);
    ensureDataTableStyles({ node: frame });
    expect(shadow.querySelectorAll(marker)).toHaveLength(1);
    expect(document.head.querySelector(marker)).toBeNull();
  });

  it('falls back to the document head for a node not yet attached', () => {
    const detached = document.createElement('div');
    ensureDataTableStyles({ node: detached });
    expect(document.head.querySelectorAll(marker)).toHaveLength(1);
  });
});
