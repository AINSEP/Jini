import { OfficeError } from '../../core/errors.js';
import { deckExportName, deckExportMime, type SlideDeck } from '../../slides.js';
import type { SlideExportControls } from './ports.js';
import { defaultSlideExportBytes } from '../export-limit.js';
import type { ExportFormat } from './export.js';

export async function downloadDeck(controls: SlideExportControls, deck: SlideDeck, format: ExportFormat, slideId?: string) {
  const { blob, name } = await loadDeckExport(controls, deck, format, slideId);
  controls.deliverDownload(blob, name);
}

export async function loadDeckExport(controls: SlideExportControls, deck: SlideDeck, format: ExportFormat, slideId?: string) {
  const limit = controls.maxExportBytes ?? defaultSlideExportBytes;
  const saved = await controls.exportDeck({ id: deck.id, revision: deck.revision, format, slideId });
  if ('bytes' in saved) {
    checkDownloadSize(saved.bytes.byteLength, limit);
    return { blob: new Blob([new Uint8Array(saved.bytes)], { type: deckExportMime[format] }), name: saved.name };
  }
  // A host can keep the editable PowerPoint renderer out of the plugin page bundle.
  if (!controls.renderStructured) throw new OfficeError('missing-capability', 'The host has not provided structured slide export.');
  const blob = await controls.renderStructured(controls.slideAssets, saved, format, slideId);
  checkDownloadSize(blob.size, limit);
  const position = slideId ? saved.slides.findIndex(({ id }) => id === slideId) + 1 : 1;
  return { blob, name: deckExportName(saved.title, format, position) };
}

function checkDownloadSize(bytes: number, limit: number) {
  if (bytes > limit) throw new OfficeError('invalid-data', 'The slide export exceeds the file size limit.');
}
