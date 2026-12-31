import { OfficeError } from '../core/errors.js';
import { z } from 'zod';
import { deckCapture, deckMarkupSave, deckPreview, isHtmlDeck, slideSize } from '../slides.js';
import { command, type SlideToolRegistry } from './tool-contract.js';
import type { SlideDocuments } from './slide-ports.js';
import type { SlideRenderer } from './slide-ports.js';
import type { SlideMarkups } from './slide-markups.js';
import type { DeckStore } from './store.js';

function targetSlide(store: DeckStore, input: { id: string; revision: number; slideId: string }) {
  const deck = store.get(input);
  if (deck.revision !== input.revision) throw new OfficeError('stale-revision', 'The deck changed. Use its latest saved revision and retry.');
  const index = deck.slides.findIndex(({ id }) => id === input.slideId);
  if (index < 0) throw new OfficeError('invalid-data', 'This slide is unavailable.');
  return { deck, index };
}

const screenshotReply = z.strictObject({ dataUrl: z.string(), width: z.literal(slideSize.width), height: z.literal(slideSize.height) });
const mediaReply = z.strictObject({ content: z.array(z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('image'), mimeType: z.string(), data: z.string(), title: z.string() }),
  z.strictObject({ type: z.literal('text'), text: z.string() }),
])) });

export function registerSlideReview({ registry, store, documents, markups, renderer }: {
  registry: SlideToolRegistry; store: DeckStore; documents: SlideDocuments; markups: SlideMarkups; renderer: SlideRenderer;
}) {
  registry.register(command({ id: 'deck.preview', description: 'Render a sandboxed HTML document for a single slide in the Slides editor, optionally with unsaved draft fields.\nUse when: the Slides UI renders a live preview iframe for a slide at a known deck revision.\nDon\'t use when: visually inspecting a rendered slide as a PNG from chat — use deck.capture instead.\nArguments: deckPreview object with `id` (deck UUID), `revision` (current saved deck revision), `slideId`, optional `draft` unsaved slide fields, optional `editable` to mark the slide text the editor can type over, and optional `boxes` with it to mark the elements the editor can move and resize.\nReturns: sandboxed HTML string for the slide.\nSide effects: none (read-only).\nFails when: CommandRefusal(\'INPUT\') if revision is stale or slideId is unavailable.\nKeywords: preview slide, render slide html, slide editor iframe. Example requests: "render a preview of slide 2"; "preview my unsaved edits on this slide".',
    input: deckPreview, output: z.string(), uiOnly: true, risk: 'read', apply: (input) => {
      const { deck, index } = targetSlide(store, input);
      return input.editable
        ? documents(deck, index, input.draft, { editable: true, ...(input.boxes && { boxes: true }) })
        : documents(deck, index, input.draft);
    } }));
  registry.register(command({ id: 'deck.capture', description: 'Capture an HTML-deck slide as a PNG for visual review, or read a slide\'s existing annotated markup image and review notes.\nUse when: inspecting how an HTML slide renders visually, or reading saved markup annotations (`markup: true`) on any slide.\nDon\'t use when: capturing a structured (non-HTML) deck slide without markup (use deck.export with format "png") or saving a new markup annotation (use deck.save_markup).\nArguments: deckCapture object with `id` (deck UUID), `revision` (current saved deck revision), `slideId`, and optional `markup` (true to read saved markup image and notes).\nReturns: for agent callers, `{ content: [{ type: "image", mimeType, data, title }, { type: "text", text }] }`; for user callers without markup, `{ dataUrl, width, height }`.\nSide effects: none (read-only).\nFails when: CommandRefusal(\'INPUT\') if revision is stale, slideId is missing, markup is requested when none is saved, the deck is not an HTML deck, or image dataUrl is invalid.\nKeywords: screenshot slide, capture slide png, view slide markup. Example requests: "take a screenshot of slide 3 to check the layout"; "read the saved review markup on this slide".',
    input: deckCapture, output: z.union([screenshotReply, mediaReply]), risk: 'read', apply: async (input, caller) => {
      const { deck, index } = targetSlide(store, input);
      if (input.markup) {
        const markup = markups.get(input);
        if (!markup) throw new OfficeError('invalid-data', 'This slide has no saved markup yet.');
        return { content: [imageContent(markup.data, 'Slide markup'), { type: 'text' as const, text: `Markup on deck revision ${markup.revision}. Notes: ${markup.note.trim() || '(none)'}` }] };
      }
      if (!isHtmlDeck(deck)) throw new OfficeError('invalid-data', 'Capture is available for HTML decks. Use deck.export with format png for a structured deck.');
      const png = await renderer.capture(await documents(deck, index), caller.signal);
      const dataUrl = `data:image/png;base64,${png}`;
      if (caller.actor === 'user') return { dataUrl, ...slideSize };
      return { content: [imageContent(dataUrl, deck.slides[index]!.content.title || `Slide ${index + 1}`),
        { type: 'text' as const, text: `Slide ${index + 1} of ${deck.slides.length}, ${input.slideId}, deck revision ${deck.revision}.` }] };
    } }));
  registry.register(command({ id: 'deck.save_markup', description: 'Save an annotated PNG or JPEG markup image and review note for a slide at the current deck revision.\nUse when: attaching visual review annotations and feedback notes to a slide.\nDon\'t use when: reading an existing saved markup or taking a fresh slide screenshot (use deck.capture).\nArguments: deckMarkupSave object with `id` (deck UUID), `slideId`, `revision` (current saved deck revision), `dataUrl` (base64 PNG or JPEG data URL), and `note`.\nReturns: `{ saved: true }`.\nSide effects: stores the markup image and note for the slide in the slide markups store; does not modify the deck slides or revision.\nFails when: CommandRefusal(\'INPUT\') if revision is stale, slideId is unavailable, or dataUrl/fields fail schema validation; CommandRefusal(\'BUSY\') during undo.\nKeywords: save slide markup, annotate slide, slide review note. Example requests: "save my annotated screenshot and comment on slide 2"; "attach review markup to this slide".',
    example: { id: '00000000-0000-4000-8000-000000000001', slideId: '00000000-0000-4000-8000-000000000001', revision: 1,
      dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jYxQAAAAASUVORK5CYII=', note: 'Review note' },
    input: deckMarkupSave, output: z.strictObject({ saved: z.literal(true) }), risk: 'local-reversible', apply: (input) => {
      targetSlide(store, input);
      markups.save(input);
      return { saved: true as const };
    } }));
}

function imageContent(dataUrl: string, title: string) {
  const match = /^data:(image\/[a-z]+);base64,(.*)$/su.exec(dataUrl);
  if (!match) throw new OfficeError('invalid-data', 'This image could not be read.');
  return { type: 'image' as const, mimeType: match[1]!, data: match[2]!, title };
}
