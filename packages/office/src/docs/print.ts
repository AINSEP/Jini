import type { OfficeFile } from '../export.js';
import { renderedFile, resolveDocumentImages, runFormat, type DocHtmlWriter, type DocRenderSource } from './format.js';
import { fallbackHtml } from './fallbacks.js';
import { showTasks, toMarkdown } from './transforms.js';

const stylesheet = '[data-page-break]{break-after:page}[data-columns="2"]{columns:2}[data-columns="3"]{columns:3}[data-paragraph-style="title"]{font-size:2em;font-weight:bold}[data-paragraph-style="subtitle"]{font-size:1.35em}';
const encoder = new TextEncoder();

export function bindPrint({ pdfHtmlExporter }: { pdfHtmlExporter: DocHtmlWriter }) {
  return async function exportPrint(source: DocRenderSource, format: 'pdf' | 'html' | 'md'): Promise<OfficeFile> {
    return runFormat(source.signal, 'io-failed', 'Could not render the document for download.', async () => {
      // Markdown is the source projection and does not embed host image bytes.
      if (format === 'md') {
        return renderedFile(source.title, format, 'text/markdown;charset=utf-8', encoder.encode(toMarkdown(source.html)));
      }
      const html = await resolveDocumentImages(source);
      if (format === 'html') {
        const title = source.title.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
        const page = '<!doctype html><meta charset="utf-8"><title>' + title + '</title><style>' + stylesheet + '</style>' + fallbackHtml(html, 'page').html;
        return renderedFile(source.title, format, 'text/html;charset=utf-8', encoder.encode(page));
      }
      const document = { title: source.title, html: showTasks(fallbackHtml(html, 'writer').html) };
      const { mime, bytes } = await pdfHtmlExporter.write({ document, limits: {} }, { signal: source.signal });
      return renderedFile(source.title, format, mime, bytes);
    });
  };
}
