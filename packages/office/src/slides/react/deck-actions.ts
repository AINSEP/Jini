import type { ExportFormat } from './export.js';

/** The built-in editor commands a host can order in a toolbar or menu, or run through `useDeckEditor`. */
export type DeckActionId =
  | 'addSlide' | 'moveUp' | 'moveDown' | 'duplicateSlide' | 'removeSlide' | 'undo' | 'fullscreen'
  | 'exportPptx' | 'exportPdf' | 'exportPng' | 'present' | 'rename' | 'deleteDeck';

/** Labels are translation keys. Icon names stay Remix names because hosts map those. */
export const deckActions: Record<DeckActionId, { label: string; icon: string; format?: ExportFormat; menuLabel?: string }> = {
  addSlide: { label: 'Add slide', icon: 'add-line' },
  moveUp: { label: 'Move up', icon: 'arrow-up-line' },
  moveDown: { label: 'Move down', icon: 'arrow-down-line' },
  duplicateSlide: { label: 'Duplicate slide', icon: 'file-copy-line' },
  removeSlide: { label: 'Remove slide', icon: 'delete-bin-line' },
  undo: { label: 'Undo', icon: 'arrow-go-back-line' },
  fullscreen: { label: 'Full screen', icon: 'fullscreen-line' },
  exportPptx: { label: 'Export PPTX', icon: 'file-ppt-2-line', format: 'pptx', menuLabel: 'PPTX' },
  exportPdf: { label: 'Export PDF', icon: 'file-pdf-2-line', format: 'pdf', menuLabel: 'PDF' },
  exportPng: { label: 'Export slide PNG', icon: 'image-line', format: 'png', menuLabel: 'PNG of this slide' },
  present: { label: 'Present', icon: 'play-line' },
  rename: { label: 'Rename', icon: 'edit-line' },
  deleteDeck: { label: 'Delete deck', icon: 'delete-bin-line' },
};

/** Keeps the host's order and drops ids that are unknown (from untyped callers) or repeated. */
export function knownActions(ids: readonly DeckActionId[]): DeckActionId[] {
  return [...new Set(ids)].filter((id) => Object.hasOwn(deckActions, id));
}
