import type { DeckEditRequest, SlideDeck } from '../../slides.js';
import type { useDeckAction, useSlideDraft } from './deck-state.js';
import type { DocumentsUi, OfficeBridge } from './ports.js';

function isSlideImage(file: File) {
  return file.type.startsWith('image/') || /\.(png|jpe?g|gif|webp)$/iu.test(file.name);
}

export function useSlideDrop({ ui, state, action, deck, library, write, run }: {
  ui: DocumentsUi; state: ReturnType<typeof useSlideDraft>; action: ReturnType<typeof useDeckAction>;
  deck: SlideDeck; library: OfficeBridge['library']; write: (request: DeckEditRequest) => Promise<SlideDeck>;
  run: (work: () => Promise<unknown>) => Promise<void>;
}) {
  const { useFileDrop, dropLibraryFiles } = ui;
  return useFileDrop((files) => void run(async () => {
    if (state.draft) throw new Error('Save or review your changes before dropping files here.');
    const image = files.find(isSlideImage);
    if (!image) throw new Error('Drop an image to add a slide');
    const imported = await dropLibraryFiles(library!, [image]);
    const id = imported.ids?.[0];
    if (!id) throw new Error(imported.failed[0]?.message ?? 'Could not import this file.');
    const updated = await write({ type: 'add_slide', id: deck.id, revision: deck.revision, afterSlideId: state.slide.id,
      slide: { layout: 'image', title: image.name.slice(0, 120), notes: '', image: { reference: `LIB:${id}`, alt: image.name.slice(0, 200) } } });
    state.select(updated.slides[state.index + 1]!.id);
  }), !library || action.pending);
}
