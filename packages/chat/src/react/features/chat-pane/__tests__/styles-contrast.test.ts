import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHAT_PANE_STYLES } from '../styles.js';

const reference = readFileSync(path.resolve(__dirname, '../../../styles/reference.css'), 'utf8');

/** Body of the first rule whose selector is exactly `selector`. */
function rule({ css, selector }: { css: string; selector: string }): string {
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const match = [...plain.matchAll(/([^{}]*)\{([^}]*)\}/g)].find((entry) => entry[1]!.trim() === selector);
  if (!match) throw new Error(`no rule for ${selector}`);
  return match[2]!;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const value = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

describe('chat pane light palette', () => {
  const pane = rule({ css: CHAT_PANE_STYLES, selector: '.jini-chat-pane' });
  const token = (name: string): string => new RegExp(`--jini-chat-${name}: (#[0-9a-f]{6})`).exec(pane)![1]!;

  it.each(['bg', 'panel', 'subtle'])('keeps muted and danger text at WCAG AA, and faint icons at 3:1, on %s', (surface) => {
    expect(contrast(token('muted'), token(surface))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token('danger'), token(surface))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token('faint'), token(surface))).toBeGreaterThanOrEqual(3);
  });

  it('draws the placeholder in the muted text color and the pane font', () => {
    expect(rule({ css: CHAT_PANE_STYLES, selector: '.jini-chat-pane .jini-composer-input::placeholder' })).toContain('var(--jini-chat-muted)');
    expect(rule({ css: CHAT_PANE_STYLES, selector: '.jini-chat-pane .jini-composer-input' })).toMatch(/font-family:\s*inherit/);
  });
});

describe('dark mode', () => {
  it.each(['.jini-chat-pane__error', '.jini-runtime-agent-icon.agent-icon-fallback'])('paints %s from theme tokens, never fixed light colors', (selector) => {
    expect(rule({ css: CHAT_PANE_STYLES, selector })).not.toMatch(/#[0-9a-f]{3,8}/i);
  });

  it('gives approval cards a dark surface', () => {
    const body = rule({ css: reference, selector: ":where([data-color-scheme='dark'], [data-theme='dark']) .jini-approval-card" });
    expect(body).toContain('var(--jini-bg-panel, #242424)');
    expect(body).toContain('var(--jini-text, #f0f0f0)');
  });
});

it('separates question labels, badges and buttons that sit on one line', () => {
  expect(rule({ css: reference, selector: '.qf-chip' })).toMatch(/gap:/);
  expect(rule({ css: reference, selector: '.jini-question-form-head,\n.jini-question-form-foot' })).toMatch(/gap:/);
});

describe('runtime popover palette', () => {
  it('is set only by selectors of no weight, so a host class replaces it', () => {
    const plain = CHAT_PANE_STYLES.replace(/\/\*[\s\S]*?\*\//g, '');
    const weighted = [...plain.matchAll(/([^{}]*)\{([^}]*)\}/g)]
      .filter((entry) => /(?:^|;)\s*--jini-chat-[\w-]+\s*:/.test(entry[2]!))
      .flatMap((entry) => entry[1]!.trim().split(/,\n/))
      .filter((selector) => selector.includes('.jini-runtime-popover'))
      .filter((selector) => selector.replace(/:where\([^()]*\)/g, '').trim() !== '');
    expect(weighted).toEqual([]);
    expect(plain).toContain(':where(.jini-runtime-popover) {');
  });
});
