import { expect, it } from 'vitest';
import { checkGeneratedAppWithOxlint } from './oxlint.js';

it('combines the fixed Oxlint rules and local TypeScript findings', async () => {
  const { ok, findings } = await checkGeneratedAppWithOxlint({ sources: {
    'src/main.ts': 'debugger;\nconst amount: number = "bad";',
  } });
  expect(ok).toBe(false);
  expect(findings).toContainEqual({ path: 'src/main.ts', line: 2, rule: 'TS2322', severity: 'error' });
  expect(findings).toContainEqual({ path: 'src/main.ts', line: 1, rule: 'eslint(no-debugger)', severity: 'error' });
});
