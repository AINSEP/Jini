export * from './pdf/index.js';
export { createPdfDocumentPort } from './pdf/document.js';
export * from './pdf/workspace.js';

declare const model: unique symbol;

/** Reserved for the Pdf model. */
export type Pdf = { readonly [model]: never };
