import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(path.resolve(__dirname, '../../styles/admin.css'), 'utf8');

describe('hint text contrast', () => {
  it('draws placeholders and the info icon with the muted token, not a faded one', () => {
    expect(css).toContain(':where(input, textarea)::placeholder { color: var(--jini-text-muted); opacity: 1; }');
    expect(css).toContain('.jini-ui-select-trigger-label.is-placeholder { color: var(--jini-text-muted); }');
    expect(css).toMatch(/\.jini-ui-info-tip-icon \{[^}]*color: var\(--jini-text-muted\)/);
  });
});

it('lets hosts override the select chevron without losing the inherited fallback', () => {
  const css = readFileSync(path.resolve(__dirname, '../../styles/admin.css'), 'utf8');
  const chevron = css.match(/\.jini-ui-select-trigger-chevron\s*\{([^}]*)\}/)?.[1];
  expect(chevron).toContain('background-color: var(--jini-theme-control-chevron-color, currentColor);');
});
