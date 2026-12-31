import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

import { findingsTargets } from '../findings-targets.mjs';

const targets = (changed: string[]) => findingsTargets({ changed, hasSources: dir => dir !== 'packages/agent-plugins' });

it('scans each changed package once, and skips folders with no sources', () => {
  expect(targets(['packages/ui/src/a.ts', 'packages/ui/package.json', 'packages/chat/src/b.ts', 'packages/agent-plugins/x/y.mjs', 'docs/z.md']))
    .toEqual(['packages/chat', 'packages/ui']);
  expect(targets(['docs/z.md'])).toEqual([]);
});

it.each(['.dependency-cruiser.mjs', 'development/quality/sonarjs.config.mjs', 'scripts/findings-baseline/sonar.json'])(
  'scans every package when %s changes', file => {
    expect(targets([file, 'packages/ui/src/a.ts'])).toEqual(['packages']);
  });

it('runs both findings ratchets on ready pull requests', () => {
  const ci = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const job = ci.slice(ci.indexOf('\n  quality-gates:'), ci.indexOf('\n  jsdom-compatibility:'));
  expect(job).toContain('github.event.pull_request.draft == false');
  expect(job).toContain('node scripts/findings-targets.mjs "$PR_BASE_SHA"');
  expect(job).toContain('node scripts/findings-ratchet.mjs sonar ');
  expect(job).toContain('node scripts/findings-ratchet.mjs depcruise ');
});
