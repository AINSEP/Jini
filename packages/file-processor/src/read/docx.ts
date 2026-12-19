import mammoth from 'mammoth';
import type { ExtractedContent, FileExtractor } from '../base/contracts.js';
import { pageText } from '../base/content.js';
import { guardOfficeArchive } from './archive.js';

export const docxExtractor: FileExtractor = {
  types: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  async extract({ bytes, limits }, { signal, cursor = 0 } = {}): Promise<ExtractedContent> {
    const buffer = await guardOfficeArchive({ bytes, limits, format: 'docx' }, signal === undefined ? {} : { signal });
    // Raw text never renders HTML. The parser's default disallows external file access.
    const { value } = await mammoth.extractRawText({ buffer });
    signal?.throwIfAborted();
    return pageText({ text: value, offset: cursor, limits });
  },
};
