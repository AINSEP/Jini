import { expect, it } from 'vitest';
import { OfficeError } from '../src/core/errors.js';
import { importFiles } from '../src/slides/react/import-files.js';

it('names each file that could not be imported with its own reason', async () => {
  const t = (text: string, values?: Record<string, string | number>) =>
    text.replace(/\{(\w+)\}/gu, (_, key: string) => String(values?.[key]));
  const summary = await importFiles(
    ['coded.pptx', 'raw.pptx', 'notes.txt'].map(name => new File([], name)),
    async file => {
      if (file.name === 'raw.pptx') throw new Error('socket hang up');
      throw new OfficeError('bad-format', 'The presentation has an invalid slide size.');
    },
    t,
  );
  expect(summary).toContain('coded.pptx: The presentation has an invalid slide size. [bad-format]');
  expect(summary).toContain('raw.pptx: The presentation could not be imported.');
  expect(summary).toContain('notes.txt: This is not a PowerPoint (.pptx or .potx) file.');
});
