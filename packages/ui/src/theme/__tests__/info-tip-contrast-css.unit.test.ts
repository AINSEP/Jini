// @vitest-environment node
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

it.each(['jini-ui-info-tip-icon', 'jini-ui-tab-bar-count', 'jini-ui-tab-bar-group-label', 'jini-tab-bar-tag'])(
  'draws .%s in the muted ink: the disabled ink is only 2.5:1 on a light page', (name) => {
    const css = readFileSync(path.resolve(__dirname, '../../styles/admin.css'), 'utf8');
    const rule = new RegExp(`(?:^|\\n)\\.${name}\\s*\\{([^}]+)\\}`).exec(css)?.[1];
    expect(rule).toMatch(/color:\s*var\(--jini-text-muted\)/);
  });
