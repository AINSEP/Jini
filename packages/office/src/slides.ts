export * from './slides/schema.js';
export * from './slides/document-style.js';
export * from './slides/record-slug.js';
export * from './slides/store.js';
export * from './slides/slide-ports.js';
export * from './slides/slide-markups.js';
export * from './slides/slide-html.js';
export * from './slides/routes.js';
export * from './slides/chart.js';
/** Reserved for the Deck model. */
export type { SlideDeck as Deck } from './slides/schema.js';
export { createMemoryDeckPersistence } from './slides/memory.js';
export * from './slides/port.js';
export { convertPresentation, importPresentation } from './slides/import-presentation.js';
export type { DeckImportCounts, DeckImportPort, DeckImportResult, PresentationSource } from './slides/import-presentation.js';
export { OfficeError } from './core/errors.js';
export type { OfficeErrorCode } from './core/errors.js';
