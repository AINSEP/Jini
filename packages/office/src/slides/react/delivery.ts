import { OfficeError } from '../../core/errors.js';
import { deckExportName, deckExportMime, type SlideDeck } from '../../slides.js';
import type { SlideExportControls } from './ports.js';
import type { ExportFormat } from './export.js';

export async function downloadDeck(controls: SlideExportControls, deck: SlideDeck, format: ExportFormat, slideId?: string) {
  const saved = await controls.exportDeck({ id: deck.id, revision: deck.revision, format, slideId });
  if ('bytes' in saved) {
    controls.deliverDownload(new Blob([new Uint8Array(saved.bytes)], { type: deckExportMime[format] }), saved.name);
    return;
  }
  // A host can keep the editable PowerPoint renderer out of the plugin page bundle.
  if (!controls.renderStructured) throw new OfficeError('missing-capability', 'The host has not provided structured slide export.');
  const blob = await controls.renderStructured(controls.slideAssets, saved, format, slideId);
  const position = slideId ? saved.slides.findIndex(({ id }) => id === slideId) + 1 : 1;
  controls.deliverDownload(blob, deckExportName(saved.title, format, position));
}
