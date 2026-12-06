import { readFileSync } from 'node:fs';
import { Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { expect, test } from 'vitest';

test('keeps navigation tool functions within the cyclomatic complexity limit', () => {
  const filename = 'packages/agentic/src/core/navigation-tools.ts';
  const source = readFileSync(new URL(`../../${filename}`, import.meta.url), 'utf8');
  const messages = new Linter({ configType: 'flat' }).verify(source, [{
    files: ['**/*.ts'],
    languageOptions: { parser: tseslint.parser },
    linterOptions: { noInlineConfig: true },
    rules: { complexity: ['error', 10] },
  }], { filename });

  expect(messages).toEqual([]);
});
