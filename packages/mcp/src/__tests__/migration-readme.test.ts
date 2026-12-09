import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('documents the compatibility and import changes for 0.7.10 hosts', () => {
  const readme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
  const [, migration] = readme.match(/\n#### Migrating from 0\.7\.10\n([\s\S]*?)(?=\n#### |\n### |$)/u) ?? [];
  expect(migration).toContain('`admit({ toolId, command, context, signal })`');
  expect(migration).toContain('`dispatch(call, context)`');
  expect(migration).toContain('`exposeToModel: true`');
  expect(migration).toContain('`{ generateExample?: boolean }`');
  expect(migration).toContain('`@jini-ai/core/tool-catalog-memory`');
  expect(migration).toMatch(/legacy.*deprecated/iu);
});
