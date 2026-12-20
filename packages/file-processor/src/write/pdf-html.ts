import { loadEngine } from '../base/optional-engine.js';
import type * as Engine from './pdf-html-engine.js';

export type { RichPageSetup, PdfHtmlDocument } from './pdf-html-engine.js';

const load = () => loadEngine(() => import('./pdf-html-engine.js'), 'html-to-pdfmake', 'jsdom', 'pdfmake');

export const pdfHtmlExporter: typeof Engine.pdfHtmlExporter = {
  types: ['application/pdf'],
  async write(...args) {
    return (await load()).pdfHtmlExporter.write(...args);
  },
};
