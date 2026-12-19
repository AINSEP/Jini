import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('documents the compatibility and import changes for 0.7.9 hosts', () => {
  const readme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
  const [, migration = ''] = readme.match(/\n#### Migrating from 0\.7\.9\n([\s\S]*?)(?=\n#### |\n### |$)/u) ?? [];
  expect(migration).toContain('`admit({ toolId, command, context, signal })`');
  expect(migration).toContain('`dispatch(call, context)`');
  expect(migration).toContain('Schema-less registrations are now zero-argument commands on model gateways.');
  expect(migration).toMatch(/`EMPTY_COMMAND_INPUT_SCHEMA`\s+\(`additionalProperties: false`\)/u);
  expect(migration).toMatch(/reject any supplied\s+field with `invalid_command_arguments`/u);
  expect(migration).toMatch(/To accept arguments, declare an `inputSchema`\./u);
  expect(migration).toMatch(/`inputExample` can illustrate IDs, URLs, money, or contact information, but is optional/u);
  expect(migration).not.toMatch(/provide\s+an authored `inputExample`/u);
  expect(migration).toContain('`exposeToModel: true`');
  expect(migration).toContain('`{ generateExample?: boolean }`');
  expect(migration).toContain('`@jini-ai/core/tool-catalog-memory`');
  expect(migration).toMatch(/legacy.*deprecated/iu);
});
