import type { OfficeFile } from '../export.js';
import { docxMime, renderedFile, resolveDocumentImages, runFormat, type DocHtmlWriter, type DocRenderSource } from './format.js';
import { cleanDocument } from './transforms.js';
import type { DocCreate } from './types.js';
import { wordPage } from './word-page.js';

export interface DocxProcessor {
  readDocxHtml(input: { bytes: Uint8Array; html: { preservePageBreaks: boolean } },
    options: { signal: AbortSignal | undefined }): Promise<string>;
  readWordText(input: { bytes: Uint8Array; format: 'doc' },
    options: { signal: AbortSignal | undefined }): Promise<string>;
  docxExporter: DocHtmlWriter;
}

export function bindDocx({ readDocxHtml, readWordText, docxExporter }: DocxProcessor) {
  async function importWord(file: OfficeFile, signal?: AbortSignal): Promise<DocCreate> {
    return runFormat(signal, 'bad-format', 'Could not read this Word document.', async () => {
      const title = file.name.replace(/\.docx?$/iu, '');
      // The legacy reader exposes text. Escape it before wrapping paragraphs so literal markup survives.
      if (file.bytes[0] === 0xd0) {
        const text = await readWordText({ bytes: file.bytes, format: 'doc' }, { signal });
        const html = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
        return { title, html: html.split(/\r\n|\n|\r/u).map(line => '<p>' + line + '</p>').join('') };
      }
      const html = await readDocxHtml({ bytes: file.bytes, html: { preservePageBreaks: true } }, { signal });
      return { title, html: cleanDocument(await wordPage(file.bytes) + html.replaceAll('<hr data-page-break="true">', '<div data-page-break="true"></div>')) };
    });
  }

  async function exportDocx(source: DocRenderSource): Promise<OfficeFile> {
    return runFormat(source.signal, 'io-failed', 'Could not render the Word document.', async () => {
      const html = await resolveDocumentImages(source);
      const { bytes } = await docxExporter.write({ document: { title: source.title, html }, limits: {} }, { signal: source.signal });
      return renderedFile(source.title, 'docx', docxMime, bytes);
    });
  }

  return { importWord, exportDocx };
}
