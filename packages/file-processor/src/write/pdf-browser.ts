import { loadEngine } from '../base/optional-engine.js';
import type * as Engine from './pdf-browser-engine.js';

export type { PdfExportDocument, PdfGraphic, PdfPage, PdfText } from './pdf-browser-engine.js';

const load = () => loadEngine(() => import('./pdf-browser-engine.js'), 'pdf-lib');

export const pdfExporter: typeof Engine.pdfExporter = {
  types: ['application/pdf'],
  async write(...args) {
    return (await load()).pdfExporter.write(...args);
  },
};
