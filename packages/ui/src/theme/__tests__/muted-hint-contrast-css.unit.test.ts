import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../../styles/admin.css', import.meta.url), 'utf8');

describe('hint text contrast', () => {
  it('draws placeholders and the info icon with the muted token, not a faded one', () => {
    expect(css).toContain(':where(input, textarea)::placeholder { color: var(--jini-text-muted); opacity: 1; }');
    expect(css).toContain('.jini-ui-select-trigger-label.is-placeholder { color: var(--jini-text-muted); }');
    expect(css).toMatch(/\.jini-ui-info-tip-icon \{[^}]*color: var\(--jini-text-muted\)/);
  });
});
