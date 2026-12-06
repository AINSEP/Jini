import { readFileSync } from 'node:fs';
import { Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { expect, test } from 'vitest';

test('keeps assistant message renderer functions within 50 code lines', () => {
  const filename = 'packages/chat/src/react/components/MessageRow.hooks.tsx';
  const source = readFileSync(new URL(`../../${filename}`, import.meta.url), 'utf8');
  const messages = new Linter({ configType: 'flat' }).verify(source, [{
    files: ['**/*.tsx'],
    languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
    linterOptions: { noInlineConfig: true },
    rules: { 'max-lines-per-function': ['error', {
      max: 50, skipBlankLines: true, skipComments: true, IIFEs: true,
    }] },
  }], { filename });

  expect(messages).toEqual([]);
});
