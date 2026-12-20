import { expect, it } from 'vitest';
import { loadEngine } from '../src/base/optional-engine.js';

it('reports the absent document peer and preserves a transitive dependency failure', async () => {
  const missing = (name: string) => Object.assign(new Error(`Cannot find package '${name}'`), { code: 'ERR_MODULE_NOT_FOUND' });

  await expect(loadEngine(async () => { throw missing('html-to-docx'); }, 'html-to-docx')).rejects.toMatchObject({
    code: 'MISSING_OPTIONAL_PEER:html-to-docx',
    message: 'Install html-to-docx to enable this file-processing feature.',
  });
  const transitive = missing('htmlparser2');
  await expect(loadEngine(async () => { throw transitive; }, 'html-to-docx')).rejects.toBe(transitive);
});
