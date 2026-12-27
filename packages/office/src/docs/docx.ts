import type { OfficeFile } from '../export.js';
import { docxMime, renderedFile, resolveDocumentImages, runFormat, type DocHtmlWriter, type DocRenderSource } from './format.js';
import { fallbackHtml } from './fallbacks.js';
import { cleanDocument, fromMarkdown, showTasks } from './transforms.js';
import type { DocCreate } from './types.js';
import { wordPage } from './word-page.js';

export interface DocxProcessor {
  readDocxHtml(input: { bytes: Uint8Array; html: { preservePageBreaks: boolean } },
    options: { signal: AbortSignal | undefined }): Promise<string>;
  readWordText(input: { bytes: Uint8Array; format: 'doc' },
    options: { signal: AbortSignal | undefined }): Promise<string>;
  docxExporter: DocHtmlWriter;
}

/** Escape plain text before wrapping each line, so literal markup survives. */
function textParagraphs(text: string) {
  const html = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return html.split(/\r\n|\n|\r/u).map(line => '<p>' + line + '</p>').join('');
}

function importText(file: OfficeFile, extension: string, signal?: AbortSignal): Promise<DocCreate> {
  return runFormat(signal, 'bad-format', 'Could not read this text file. Save it as UTF-8 and try again.', async () => {
    const title = file.name.slice(0, -extension.length);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(file.bytes);
    return { title, html: extension.toLowerCase() === '.md' ? fromMarkdown(text) : textParagraphs(text) };
  });
}

export function bindDocx({ readDocxHtml, readWordText, docxExporter }: DocxProcessor) {
  /** Also reads .md and .txt files, so a host wired for Word import accepts them unchanged. */
  async function importWord(file: OfficeFile, signal?: AbortSignal): Promise<DocCreate> {
    const extension = /\.(?:md|txt)$/iu.exec(file.name)?.[0];
    if (extension) return importText(file, extension, signal);
    return runFormat(signal, 'bad-format', 'Could not read this Word document.', async () => {
      const title = file.name.replace(/\.docx?$/iu, '');
      // The legacy reader exposes text.
      if (file.bytes[0] === 0xd0) {
        const text = await readWordText({ bytes: file.bytes, format: 'doc' }, { signal });
        return { title, html: textParagraphs(text) };
      }
      const html = await readDocxHtml({ bytes: file.bytes, html: { preservePageBreaks: true } }, { signal });
      return { title, html: cleanDocument(await wordPage(file.bytes) + html.replaceAll('<hr data-page-break="true">', '<div data-page-break="true"></div>')) };
    });
  }

  async function exportDocx(source: DocRenderSource): Promise<OfficeFile> {
    return runFormat(source.signal, 'io-failed', 'Could not render the Word document.', async () => {
      const html = showTasks(fallbackHtml(await resolveDocumentImages(source), 'writer').html);
      const { bytes } = await docxExporter.write({ document: { title: source.title, html }, limits: {} }, { signal: source.signal });
      return renderedFile(source.title, 'docx', docxMime, bytes);
    });
  }

  return { importWord, exportDocx };
}
