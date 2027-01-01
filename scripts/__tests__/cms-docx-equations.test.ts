import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

test('the independently installed document readers share the same equation conversion', () => {
  const source = new URL('../../packages/file-processor/src/read/docx-equations.ts', import.meta.url);
  const target = new URL('../../packages/cms/src/media/plugins/document-text/docx-equations.ts', import.meta.url);
  expect(readFileSync(target, 'utf8').split('\n').slice(1).join('\n')).toBe(readFileSync(source, 'utf8'));
});
