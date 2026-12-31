import { resolveSlideIds, type SlideIds } from './compatibility.js';
import { officeExportFile, type FileExporter, type WorkspaceContext } from './tool-contract.js';
import type { SlideFailure as DocumentFailure } from './slide-ports.js';
import { OfficeError } from '../core/errors.js';
import { withinExportLimit } from './export-limit.js';
import { randomUUID } from 'node:crypto';
import { defineTool, type SurfaceEmitter } from '@jini-ai/core';
import { A2UI_DISPLAY_ONLY_PROPERTY, createLabCatalog, parseAgentToRendererMessage } from '@jini-ai/protocol/a2ui';
import { z } from 'zod';
import { command, type CommandCaller, type SlideToolRegistry } from './tool-contract.js';
import { emptyInput, nativeOutput } from './tool-contract.js';
import {
  chartSource, deckAddSlide, deckAddress, deckApplyTheme, deckCreate, deckExport, deckExportMime, deckExportName, deckGet, deckSaved, deckRename, deckMoveSlide,
  deckRemoveSlide, deckUndo, deckUpdateSlide, deckTheme, deckStyle, deckSetStyle, deckMoveTo, deckDuplicateSlide, deckPresent,
  deckCopy, deckFindText, deckReplaceText, deckRestore, deckTitle, isHtmlDeck, libraryAsset, slideContent, slideLayout, type SlideDeck,
} from '../slides.js';
import type { SlideAssets } from './slide-ports.js';
import { authorizeReferences } from './reference-access.js';
import { findText, replaceText } from './text-search.js';
import { importPresentation, type DeckImportPort } from './import-presentation.js';
import type { DeckStore } from './store.js';
import { designedDeckGuidance } from './guidance.js';
import type { SlideDocuments } from './slide-ports.js';
import type { PptxSummary, SlideRenderer } from './slide-ports.js';

export const deckGuidance = designedDeckGuidance + ' For structured outline decks, use deck.create with title, bullets, two-column, chart or image slides. ' +
  'For existing decks use deck.list by title, or use the open record ID on the Slides page. Read slide IDs and revision with deck.get, ' +
  'then use deck.rename to rename the deck itself, deck.move_slide to reorder existing slides one position at a time, or deck.remove_slide to remove a slide by ID. Keep the existing deck and slides when revising its order. Use the revision returned by each edit for the next one. Use deck.add_slide, deck.update_slide, deck.apply_theme or deck.undo for other edits. Read a specific slide with deck.get and its slideId. ' +
  'To use a chart or image, use a Library reference shared with this chat. For charts, the range has a label column followed by numeric values, and chartType may be bar (vertical), line or pie. ' +
  'Add slides in order so the preview fills in progressively. Use deck.apply_theme for structured decks and finish with a short summary of the storyline. ' +
  'Use deck.open only on request. For export, stay on the current page and pass the saved id and latest revision directly to deck.export. Use deck.present only for presenter or audience view. deck.get, deck.save and deck.export default to the open deck. When asked to save a deck, use deck.save to confirm its persisted revision. ' +
  'Use deck.export for a full-deck PDF or PPTX, or for a single-slide PNG with slideId, and include its returned path as a Markdown link. ';

type Ports = { ids?: SlideIds; store: DeckStore; assets: SlideAssets; documents: SlideDocuments;
  exportFile: FileExporter; renderer: SlideRenderer; navigate: (page: string) => void; report?: DocumentFailure;
  setWorkspace: (caller: CommandCaller, workspace: WorkspaceContext) => void;
  /** False leaves out `deck.delete`, for a host that removes decks its own way. */
  deckDelete?: boolean | undefined;
  maxExportBytes?: number;
  deckImport?: DeckImportPort<CommandCaller>; };


function outline(deck: SlideDeck) {
  const { id, slug, title, theme, revision, canUndo, slides } = deck;
  return { id, ...(slug && { slug }), title, theme, revision, canUndo, designed: isHtmlDeck(deck), slides: slides.map(({ id, content }) => ({
    id, title: content.title, layout: content.layout,
  })) };
}

async function emitDeck(emit: SurfaceEmitter, deck: Pick<SlideDeck, 'id' | 'title'>, component: string) {
  const surfaceId = randomUUID();
  const { catalogId } = createLabCatalog({});
  const messages = [
    { createSurface: { surfaceId, catalogId, surfaceProperties: { [A2UI_DISPLAY_ONLY_PROPERTY]: true } } },
    { updateComponents: { surfaceId, components: [{ id: 'root', component, deckId: deck.id, title: deck.title }] } },
  ];
  for (const raw of messages) {
    const parsed = parseAgentToRendererMessage({ raw: { version: 'v1.0', ...raw } });
    if (!parsed.ok) throw new OfficeError('bad-format', `Could not encode the slide preview: ${parsed.message}`);
    await emit({ channel: 'a2ui', payload: { message: parsed.message } });
  }
  return surfaceId;
}

const previewFields = { surfaceId: z.uuid().optional(), notice: z.string().optional() };

async function deckPreview(deck: Pick<SlideDeck, 'id' | 'title'>, caller: CommandCaller, operation: string,
  { ids, report }: Pick<Ports, 'ids' | 'report'>) {
  const emit = caller.tool?.options?.emitSurface;
  // Native imports and hosts without a chat renderer still save the deck normally.
  if (caller.actor === 'user' || !emit) return {};
  try {
    return { surfaceId: await emitDeck(emit, deck, resolveSlideIds(ids).component) };
  } catch (error) {
    report?.({ operation, error });
    return { notice: 'The deck was saved in Office → Slides. The chat preview could not be displayed.' };
  }
}

const summarySchema = deckUndo.extend({ slug: z.string().optional(), title: z.string(), theme: deckTheme, slideCount: z.number().int() });
const slideSchema = z.strictObject({ id: z.uuid(), content: slideContent });
const outlineSchema = deckUndo.extend({
  slug: z.string().optional(), title: z.string(), theme: deckTheme, canUndo: z.boolean(), designed: z.boolean(),
  slides: z.array(z.strictObject({ id: z.uuid(), title: z.string(), layout: slideLayout })),
});
const fullDeck = outlineSchema.omit({ designed: true }).extend({ slides: z.array(slideSchema), style: deckStyle.optional() });
const editReply = z.union([fullDeck, outlineSchema]);
const editResult = (deck: SlideDeck, caller: CommandCaller) => caller.actor === 'user' ? deck : outline(deck);

function savedDeck(store: DeckStore, input: z.infer<typeof deckSaved>, caller: CommandCaller) {
  const workspace = caller.chatScope?.workspace;
  const id = input.id ?? (workspace?.page === 'slides' ? workspace.recordId ?? workspace.recordSlug : undefined);
  if (!id) throw new OfficeError('invalid-data', 'Open a deck or find its ID with deck.list.');
  const deck = store.get({ id });
  if (input.revision !== undefined && input.revision !== deck.revision) {
    throw new OfficeError('stale-revision', 'The deck changed. Use its latest saved revision and retry.');
  }
  return deck;
}

function registerDeckNavigation({ registry, store, navigate, setWorkspace }: Ports & { registry: SlideToolRegistry }) {
  const open = (page: string, id: string, caller: CommandCaller) => {
    if (caller.chatScope?.openPage) {
      caller.chatScope.openPage(page);
      setWorkspace(caller, { page: 'slides', recordId: id, recordSlug: store.get({ id }).slug });
    } else navigate(page);
  };
  registry.register(command({ id: 'deck.open', description: 'Open a saved slide deck in Office → Slides.\nUse when: The user explicitly asks to open or view a specific presentation in the Slides view.\nDon\'t use when: Reading slides without navigating — use deck.get instead; searching for a deck by title — use deck.list instead; starting presenter or audience view — use deck.present instead.\nArguments: id (deck slug, UUID, or slides/<slug>, obtainable from deck.list; deckId is also accepted by the handler).\nReturns: For agent callers, deck outline { id, slug?, title, theme, revision, canUndo, designed, slides: [{ id, title, layout }], route }; for user callers, full SlideDeck.\nSide effects: Navigates the workspace to #/slides/<slug-or-id> and sets the active workspace record for agent callers. Does not modify deck contents.\nFails when: Throws CommandRefusal with code INPUT on invalid input or when the deck does not exist, or UNAVAILABLE if disabled.\nKeywords: open presentation, view slide deck, show slides. Examples: "Open my Q3 pitch deck"; "Show the onboarding presentation in Slides".',
    input: z.union([z.strictObject({ id: z.union([deckAddress, z.string().regex(/^slides\/[a-z0-9-]+$/u)]) }),
      z.strictObject({ deckId: deckAddress })]), inputSchema: z.toJSONSchema(z.strictObject({
      id: z.string().describe('Deck slug, UUID or slides/<slug>'),
    })),
    output: z.union([fullDeck, outlineSchema.extend({ route: z.string() })]), risk: 'read',
    apply: (input, caller) => {
      // Models often name the deck ID deckId; accept it so the open does not fail on the first try.
      const id = 'id' in input ? input.id : input.deckId;
      const deck = store.get({ id: id.replace(/^slides\//u, '') });
      if (caller.actor === 'user') return deck;
      const page = `slides/${deck.slug ?? deck.id}`;
      open(page, deck.id, caller);
      return { ...outline(deck), route: `#/${page}` };
    } }));
  registry.register(command({ id: 'deck.present', description: 'Open a slide deck in presenter view or audience view.\nUse when: The user asks to present a deck, start a slideshow, or open presenter notes/timer or audience mode.\nDon\'t use when: Opening the deck for normal editing — use deck.open instead; reading slide content without presenting — use deck.get instead.\nArguments: id (optional deck slug or UUID; defaults to the active Slides workspace deck), revision (optional positive integer to check freshness), slideId (optional slide UUID from deck.get; defaults to the first slide), mode ("presenter" or "audience"; defaults to "presenter").\nReturns: Object { route } with the presenter or audience hash route.\nSide effects: Navigates the workspace to the presenter or audience route for agent callers. Does not modify deck contents.\nFails when: Throws CommandRefusal with code INPUT if no active deck or id is given, the deck or slideId is unavailable, or revision mismatches; or UNAVAILABLE if disabled.\nKeywords: present slides, slideshow mode, presenter view. Examples: "Start presenting this deck"; "Open slide 3 in audience view".',
    input: deckPresent, output: z.strictObject({ route: z.string() }), risk: 'read', apply: (input, caller) => {
      const deck = savedDeck(store, input, caller);
      const slide = input.slideId ? deck.slides.find(({ id }) => id === input.slideId) : deck.slides[0];
      if (!slide) throw new OfficeError('invalid-data', 'This slide is unavailable.');
      const page = `slides/${deck.slug ?? deck.id}/present/${input.mode ?? 'presenter'}/${slide.id}`;
      if (caller.actor !== 'user') open(page, deck.id, caller);
      return { route: `#/${page}` };
    } }));
  registry.register(command({ id: 'deck.save', description: 'Confirm the persisted revision of a slide deck.\nUse when: The user asks to save a deck or verify that the latest slide edits are persisted.\nDon\'t use when: Exporting a deck file to PDF, PPTX, or PNG — use deck.export instead; reading slides or style — use deck.get instead.\nArguments: id (optional deck slug or UUID; defaults to the active Slides deck), revision (optional positive integer to verify no newer edits occurred).\nReturns: Object { id, title, revision, saved: true }.\nSide effects: None (read-only; deck write commands already persist immediately).\nFails when: Throws CommandRefusal with code INPUT if no deck is open or id is missing, the deck does not exist, or revision does not match the saved revision; or UNAVAILABLE if disabled.\nKeywords: save deck, confirm saved slides, check presentation revision. Examples: "Save my presentation"; "Make sure my slide deck is saved".',
    input: deckSaved, output: deckUndo.extend({ title: z.string(), saved: z.literal(true) }), risk: 'read',
    apply: (input, caller) => {
      const { id, title, revision } = savedDeck(store, input, caller);
      return { id, title, revision, saved: true as const };
    } }));
}

function registerDeckExport({ registry, store, exportFile, documents, renderer, maxExportBytes }: Ports & { registry: SlideToolRegistry }) {
  const slideCount = z.number().int().nonnegative().optional();
  const exportedFile = officeExportFile.extend({ revision: z.number().int().positive(),
    editableSlides: slideCount, pictureSlides: slideCount });
  registry.register(command({ id: 'deck.export', description: 'Export a slide deck to PDF or PPTX, or export one slide to PNG, and save the file to the Library.\nUse when: The user asks to download, export, or share a presentation as PDF or PowerPoint, or render a single slide as a PNG image.\nDon\'t use when: Confirming the saved deck state — use deck.save instead; presenting slides on screen — use deck.present instead.\nArguments: format (required: "pptx", "pdf", or "png"), id (optional deck slug or UUID from deck.list; defaults to the active deck), revision (optional positive integer from deck.get or prior edit), slideId (optional slide UUID, valid only when format is "png"; defaults to the first slide).\nReturns: For agent callers, exported Library file metadata (including path and Library reference) plus revision; for user callers, { name, bytes } or full SlideDeck for structured PPTX. In PPTX of designed (HTML) decks the text is editable; charts, drawings and special text effects stay pictures. Agent results count editableSlides and pictureSlides; slides counted in pictureSlides have no editable text, so tell the user.\nSide effects: Renders the deck and saves a new exported file into the Library linked to the current chat. Does not modify the slide deck itself.\nFails when: Throws CommandRefusal with code INPUT if no deck is open/found, revision mismatches, slideId is passed with pdf/pptx, slideId is not found, or the host has no structured renderer; BUSY while undoing; or UNAVAILABLE if disabled.\nKeywords: export presentation, download pdf slides, save powerpoint pptx. Examples: "Export this deck as a PDF"; "Save slide 2 as a PNG image".',
    input: deckExport, output: z.union([fullDeck, z.strictObject({ name: z.string(), bytes: z.custom<Uint8Array>((value) => value instanceof Uint8Array) }),
      exportedFile]), outputSchema: z.toJSONSchema(exportedFile),
    risk: 'local-reversible', apply: async (input, caller) => {
      const deck = savedDeck(store, input, caller);
      const { format, slideId } = input;
      const index = exportIndex(deck, input);
      const name = deckExportName(deck.title, format, index + 1);
      const designed = isHtmlDeck(deck);
      // Preserve the renderer's editable PowerPoint export for decks without authored HTML.
      if (!designed && caller.actor === 'user') return deck;
      let summary: PptxSummary | undefined;
      const onPptxSummary = (counts: PptxSummary) => { summary = counts; };
      const bytes = designed ? await renderer.render(deck, documents, format, index, caller.signal, { onPptxSummary })
        : await renderStructuredDeck(deck, format, slideId, caller);
      withinExportLimit(bytes, format, maxExportBytes);
      if (caller.actor === 'user') return { name, bytes };
      // Rendering may take long enough for another writer to supersede the selected revision.
      savedDeck(store, { id: deck.id, revision: deck.revision }, caller);
      const file = await exportFile({ name, mime: deckExportMime[format], bytes }, {
        chatId: caller.chatScope?.libraryChatId, signal: caller.signal,
        source: { id: deck.id, expectedRevision: deck.revision },
      });
      return { ...file, revision: deck.revision, ...summary };
    } }));
}

function exportIndex(deck: SlideDeck, { format, slideId }: z.infer<typeof deckExport>) {
  if (slideId && format !== 'png') throw new OfficeError('invalid-data', 'Use slideId only when exporting a PNG.');
  const index = slideId ? deck.slides.findIndex((slide) => slide.id === slideId) : 0;
  if (index < 0 || !deck.slides[index]) throw new OfficeError('invalid-data', 'This slide is unavailable.');
  return index;
}

function renderStructuredDeck(deck: SlideDeck, format: z.infer<typeof deckExport>['format'], slideId: string | undefined, caller: CommandCaller) {
  const render = caller.chatScope?.renderDeck;
  if (!render) throw new OfficeError('missing-capability', 'The host has not provided a structured slide renderer.');
  return render({ type: 'exportDeck', deck, format, slideId }, caller.signal);
}

function registerDeckReads({ registry, store, assets }: Ports & { registry: SlideToolRegistry }) {
  registry.register(command({ id: 'deck.list', description: 'Find saved Office slide decks by title or slug.\nUse when: Looking up existing presentations or resolving a deck title to its UUID, slug, and current revision.\nDon\'t use when: Reading the slides or style inside a known deck — use deck.get instead; opening a deck on screen — use deck.open instead.\nArguments: query (optional substring up to 120 chars to match title or slug), search (optional alias for query), offset (optional non-negative integer for pagination; returns up to 25 decks per page).\nReturns: For agent callers, { decks: [{ id, slug?, title, theme, revision, slideCount }], nextOffset }; for user callers, full array of deck summaries.\nSide effects: None (read-only).\nFails when: Throws CommandRefusal with code INPUT on invalid arguments, or UNAVAILABLE if disabled.\nKeywords: find presentations, list slide decks, search slides. Examples: "List my slide decks"; "Find the presentation about quarterly goals".',
    input: z.strictObject({ query: z.string().max(120).optional(), search: z.string().max(120).optional().describe('Same as query.'),
      offset: z.number().int().nonnegative().optional() }),
    output: z.union([z.array(summarySchema), z.strictObject({ decks: z.array(summarySchema), nextOffset: z.number().nullable() })]),
    risk: 'read', apply: ({ query: text, search, offset = 0 }, caller) => {
      const query = text ?? search ?? '';
      const decks = store.list();
      if (caller.actor === 'user') return decks;
      const matches = decks.filter(({ title, slug }) => [title, slug].some((name) => name?.toLowerCase().includes(query.trim().toLowerCase())));
      return { decks: matches.slice(offset, offset + 25), nextOffset: matches.length > offset + 25 ? offset + 25 : null };
    } }));
  registry.register(command({ id: 'deck.get', description: 'Read a slide deck outline and shared style, or read one slide’s full content and HTML by slideId.\nUse when: Inspecting slide IDs, titles, layouts, revision, or shared style before editing, or reading a specific slide’s body, notes, or HTML.\nDon\'t use when: Searching across decks by title — use deck.list instead; opening the deck in the Slides UI — use deck.open instead.\nArguments: id (optional deck slug or UUID from deck.list; defaults to the active Slides deck), slideId (optional slide UUID to return that single slide’s full content instead of the deck outline).\nReturns: Without slideId, { id, slug?, title, theme, revision, canUndo, designed, slides: [{ id, title, layout }], style? }; with slideId, { id, slug?, revision, slide: { id, content } }; full SlideDeck for user callers.\nSide effects: None (read-only).\nFails when: Throws CommandRefusal with code INPUT if no active deck or id is provided, the deck is unavailable, or slideId is not found; or UNAVAILABLE if disabled.\nKeywords: inspect slides, read presentation outline, get slide content. Examples: "Show me the slides in my deck"; "Read the speaker notes on slide 4".',
    input: deckGet.partial().extend({ slideId: z.uuid().optional() }),
    output: z.union([fullDeck, outlineSchema.extend({ style: deckStyle.optional() }), deckUndo.extend({ slug: z.string().optional(), slide: slideSchema })]),
    risk: 'read', apply: ({ id, slideId }, caller) => {
      const deck = savedDeck(store, { id }, caller);
      if (caller.actor === 'user') return deck;
      if (!slideId) return { ...outline(deck), ...(deck.style && { style: deck.style }) };
      const slide = deck.slides.find((item) => item.id === slideId);
      if (!slide) throw new OfficeError('invalid-data', 'This slide is unavailable.');
      return { id: deck.id, ...(deck.slug && { slug: deck.slug }), revision: deck.revision, slide };
    } }));
  registry.register(command({ id: 'deck.chart', description: 'Read chart series data from a range in a Library spreadsheet for the Slides UI.\nUse when: Called by the Slides renderer to load chart labels and numeric values for a chart slide.\nDon\'t use when: Acting as the chat assistant — this command is UI-only; use sheet.inspect or sheet.query to read spreadsheet data instead.\nArguments: source ({ reference: "LIB:<uuid>", worksheet, range like "A1:B8", headers: boolean }).\nReturns: Object { series, points: [{ label, value }] }.\nSide effects: None (read-only).\nFails when: Throws CommandRefusal with code HUMAN_REQUIRED if called by the agent, INPUT on invalid source/range, or UNAVAILABLE if disabled.\nKeywords: slide chart data, spreadsheet chart range, chart series. Examples: "Load chart data for a slide"; "Read chart values from a spreadsheet range".',
    input: z.strictObject({ source: chartSource }), uiOnly: true, risk: 'read',
    output: z.strictObject({ series: z.string(), points: z.array(z.strictObject({ label: z.string(), value: z.number() })) }),
    apply: ({ source }, caller) => assets.chart(source, caller) }));
  registry.register(command({ ...nativeOutput, id: 'deck.image', description: 'Read a thumbnail image from the Library for the Slides UI.\nUse when: Called by the Slides renderer to display a Library image embedded in a slide.\nDon\'t use when: Acting as the chat assistant — this command is UI-only; use deck.get to inspect slide image references instead.\nArguments: reference (required "LIB:<uuid>" Library asset reference).\nReturns: Image thumbnail bytes (Uint8Array).\nSide effects: None (read-only).\nFails when: Throws CommandRefusal with code HUMAN_REQUIRED if called by the agent, INPUT on invalid reference, or UNAVAILABLE if disabled.\nKeywords: slide image thumbnail, load slide picture, library slide image. Examples: "Load a slide image from Library"; "Fetch thumbnail for a presentation image".',
    input: emptyInput.extend({ reference: libraryAsset }), risk: 'read', apply: ({ reference }) => assets.image(reference, 'thumbnail') }));
}

function registerDeckWrites({ registry, store, assets, ...ports }: Ports & { registry: SlideToolRegistry }) {
  registry.register(command({ id: 'deck.create', description: 'Create a new saved slide deck and display a live chat preview when available.\nUse when: Starting a brand-new presentation from scratch, either as structured slides or designed HTML slides with an optional shared style.\nDon\'t use when: Adding slides to or revising an existing presentation — use deck.add_slide, deck.update_slide, or deck.set_style instead.\nArguments: title (required trimmed string, 1–120 chars), theme (optional: "paper", "midnight", "fern", or "terracotta"; default "paper"), style (optional shared HTML deck style patch with colors, fonts, header, footer), slides (optional array of slideContent objects; defaults to one blank title or html slide).\nReturns: Deck outline { id, slug?, title, theme, revision, canUndo, designed, slides } plus optional surfaceId or notice for agent callers; full SlideDeck for user callers. Use id and revision for follow-up edits.\nSide effects: Persists a new deck in the deck store and emits a chat preview surface if available. Does not navigate the workspace page.\nFails when: Throws CommandRefusal with code INPUT on invalid slide/style fields; BUSY while undoing; or UNAVAILABLE if disabled.\nKeywords: create presentation, new slide deck, make slides. Examples: "Create a 5-slide pitch deck for our product launch"; "Make a new presentation about team onboarding".',
    input: deckCreate, output: z.union([fullDeck, outlineSchema.extend(previewFields)]),
    risk: 'local-reversible', guidanceCapabilities: ['slide-design'], apply: async (data, caller) => {
      const deck = store.create(data, (draft) => authorizeReferences(assets, caller, draft));
      if (caller.actor === 'user') return deck;
      return { ...outline(deck), ...await deckPreview(deck, caller, 'deck.create', ports) };
    } }));
  registry.register(command({ id: 'deck.add_slide', description: 'Add a new structured or HTML slide to an existing deck.\nUse when: Appending or inserting a new slide into a deck at the end, at a 1-based position, or immediately after another slide.\nDon\'t use when: Creating a new deck — use deck.create instead; editing an existing slide — use deck.update_slide instead; copying an existing slide — use deck.duplicate_slide instead.\nArguments: id (required deck UUID from deck.list/deck.get), revision (required latest positive integer revision), slide (required slideContent object), position (optional 1-based index), afterSlideId (optional slide UUID; mutually exclusive with position; omit both to append).\nReturns: Updated deck outline with incremented revision and updated slides list (full SlideDeck for user callers).\nSide effects: Inserts and saves the new slide in the deck store and records an undo snapshot.\nFails when: Throws CommandRefusal with code INPUT if deck or afterSlideId is unavailable, both position and afterSlideId are supplied, position is out of range; Error on stale revision; BUSY while undoing; or UNAVAILABLE if disabled.\nKeywords: add slide, insert slide, append presentation page. Examples: "Add a summary slide at the end of my deck"; "Insert a chart slide after slide 2".',
    input: deckAddSlide, output: editReply, risk: 'local-reversible', guidanceCapabilities: ['slide-design'], apply: (data, caller) => {
      return editResult(store.edit({ type: 'add_slide', ...data },
        (next, previous) => authorizeReferences(assets, caller, next, previous)), caller);
    } }));
  registry.register(command({ id: 'deck.update_slide', description: 'Update an existing slide’s content, layout, notes, or HTML by slideId and current deck revision.\nUse when: Revising text, bullets, speaker notes, layout, image/chart source, or HTML on a specific slide in an existing deck.\nDon\'t use when: Adding a new slide — use deck.add_slide instead; changing deck-wide title — use deck.rename instead; changing deck-wide HTML colors/fonts/chrome — use deck.set_style instead.\nArguments: id (required deck UUID), revision (required latest positive integer revision from deck.get or last edit), slideId (required stable slide UUID from deck.get), patch (partial fields for the selected layout). All layouts accept title and notes. Use subtitle for title slides, bullets for bullet slides, image for image slides, left and right for two-column slides, source and chartType ("bar", "line", or "pie") for chart slides, and html, section, footnote, and chrome for HTML slides. Pass layout to switch layouts.\nReturns: Updated deck outline with new revision and slides list (full SlideDeck for user callers).\nSide effects: Persists the patched slide and pushes the previous deck state onto undo history. Does not change slide IDs.\nFails when: Throws CommandRefusal with code INPUT if deck or slideId is unavailable, patch fields are incompatible with the layout; Error on stale revision; BUSY while undoing; or UNAVAILABLE if disabled.\nKeywords: edit slide, update slide content, change speaker notes. Examples: "Update the bullets on slide 3"; "Add speaker notes to the intro slide".',
    input: deckUpdateSlide, output: editReply, risk: 'local-reversible', guidanceCapabilities: ['slide-design'], apply: (data, caller) =>
      editResult(store.edit({ type: 'update_slide', ...data },
        (next, previous) => authorizeReferences(assets, caller, next, previous)), caller) }));
  registry.register(command({ id: 'deck.apply_theme', description: 'Apply a named theme to a structured slide deck.\nUse when: Changing the visual preset ("paper", "midnight", "fern", or "terracotta") of a structured deck.\nDon\'t use when: Styling a designed HTML deck with custom colors, fonts, header, or footer — use deck.set_style instead.\nArguments: id (required deck UUID), revision (required latest positive integer revision), theme (required: "paper", "midnight", "fern", or "terracotta").\nReturns: Updated deck outline with the new theme and revision (full SlideDeck for user callers).\nSide effects: Updates and persists the deck’s theme and records an undo snapshot. Does not alter slide text or order.\nFails when: Throws CommandRefusal with code INPUT if deck is unavailable or theme is invalid; Error on stale revision; BUSY while undoing; or UNAVAILABLE if disabled.\nKeywords: change deck theme, presentation style preset, slide color theme. Examples: "Switch my presentation to the midnight theme"; "Apply the fern theme to this deck".',
    input: deckApplyTheme, output: editReply, risk: 'local-reversible',
    apply: (data, caller) => editResult(store.edit({ type: 'apply_theme', ...data }), caller) }));
  registry.register(command({ id: 'deck.undo', description: 'Undo the last saved edit to a slide deck.\nUse when: Reverting the most recent saved deck modification (such as a slide edit, reorder, deletion, rename, or theme/style change) when canUndo is true.\nDon\'t use when: Undoing a non-deck app command — use the app undo flow instead; editing a slide directly — use deck.update_slide instead.\nArguments: id (required deck UUID), revision (required latest positive integer revision from deck.get or the last edit).\nReturns: Restored deck outline with updated revision, slides, and canUndo flag (full SlideDeck for user callers).\nSide effects: Pops the latest deck history entry and saves the prior deck state. Does not affect other decks.\nFails when: Throws CommandRefusal with code INPUT if deck is unavailable or has no undo history; Error on stale revision; BUSY while undoing; or UNAVAILABLE if disabled.\nKeywords: undo slide edit, revert presentation change, roll back deck. Examples: "Undo my last change to the deck"; "Bring back the slide I just deleted".',
    input: deckUndo, output: editReply, risk: 'local-reversible',
    apply: (data, caller) => editResult(store.edit({ type: 'undo', ...data }), caller) }));
  registry.register(command({ id: 'deck.rename', description: 'Rename a slide deck without changing its slides.\nUse when: Changing the deck’s overall title.\nDon\'t use when: Changing the title text on an individual slide — use deck.update_slide instead.\nArguments: id (required deck UUID), revision (required latest positive integer revision), title (required trimmed string, 1–120 chars).\nReturns: Updated deck outline with the new title and incremented revision (full SlideDeck for user callers).\nSide effects: Saves the updated deck title and records an undo snapshot. Does not modify slides, theme, or style.\nFails when: Throws CommandRefusal with code INPUT if deck is unavailable or title is empty/too long; Error on stale revision; BUSY while undoing; or UNAVAILABLE if disabled.\nKeywords: rename presentation, change deck title, retitle slides. Examples: "Rename this deck to Q4 Roadmap"; "Change the presentation title".',
    input: deckRename, output: editReply, risk: 'local-reversible',
    apply: (data, caller) => editResult(store.edit({ type: 'rename', ...data }), caller) }));
  registry.register(command({ id: 'deck.move_slide', description: 'Move an existing slide up or down by one position in the deck.\nUse when: Nudging a slide one slot earlier or later while keeping all slide IDs intact.\nDon\'t use when: Moving a slide directly to a specific slide number across multiple positions — use deck.move_to instead.\nArguments: id (required deck UUID), revision (required latest positive integer revision), slideId (required slide UUID from deck.get), direction (required: "up" or "down").\nReturns: Updated deck outline with reordered slides and new revision (full SlideDeck for user callers).\nSide effects: Reorders the slide array in storage and records an undo snapshot (no-op if already at the boundary). Does not change slide IDs or content.\nFails when: Throws CommandRefusal with code INPUT if deck or slideId is unavailable; Error on stale revision; BUSY while undoing; or UNAVAILABLE if disabled.\nKeywords: reorder slide, move slide up, move slide down. Examples: "Move slide 3 up one spot"; "Shift the summary slide down".',
    input: deckMoveSlide, output: editReply, risk: 'local-reversible',
    apply: (data, caller) => editResult(store.edit({ type: 'move_slide', ...data }), caller) }));
  registry.register(command({ id: 'deck.remove_slide', description: 'Remove one slide from a slide deck by slideId.\nUse when: Deleting an unwanted slide from a deck that has at least two slides.\nDon\'t use when: Editing or replacing a slide’s content — use deck.update_slide instead; undoing a recent slide addition — use deck.undo instead.\nArguments: id (required deck UUID), revision (required latest positive integer revision), slideId (required slide UUID from deck.get).\nReturns: Updated deck outline with the slide removed and incremented revision (full SlideDeck for user callers).\nSide effects: Removes the slide from the saved deck and records an undo snapshot. Remaining slides keep their IDs.\nFails when: Throws CommandRefusal with code INPUT if deck or slideId is unavailable or if the deck has only one slide; Error on stale revision; BUSY while undoing; or UNAVAILABLE if disabled.\nKeywords: delete slide, remove presentation page, drop slide. Examples: "Delete slide 4 from my deck"; "Remove the appendix slide".',
    input: deckRemoveSlide, output: editReply, risk: 'local-reversible',
    apply: (data, caller) => editResult(store.edit({ type: 'remove_slide', ...data }), caller) }));
}

function registerDesignedDeckWrites({ registry, store, assets }: Ports & { registry: SlideToolRegistry }) {
  registry.register(command({ id: 'deck.duplicate_slide', description: 'Duplicate an existing slide and insert the copy immediately after it.\nUse when: Creating a new slide that starts from an existing slide’s layout, content, or HTML.\nDon\'t use when: Adding a brand-new slide from scratch — use deck.add_slide instead.\nArguments: id (required deck UUID), revision (required latest positive integer revision), slideId (required slide UUID from deck.get).\nReturns: Updated deck outline containing the new slide’s generated UUID and incremented revision (full SlideDeck for user callers).\nSide effects: Inserts the duplicated slide into storage and records an undo snapshot. Does not alter the original slide.\nFails when: Throws CommandRefusal with code INPUT if deck or slideId is unavailable; Error on stale revision; BUSY while undoing; or UNAVAILABLE if disabled.\nKeywords: duplicate slide, copy slide, clone presentation page. Examples: "Duplicate slide 2 so I can adapt it"; "Make a copy of the metrics slide".',
    input: deckDuplicateSlide, output: editReply, risk: 'local-reversible',
    apply: (data, caller) => editResult(store.edit({ type: 'duplicate_slide', ...data }), caller) }));
  registry.register(command({ id: 'deck.move_to', description: 'Move an existing slide directly to a 1-based position in the deck.\nUse when: Reordering a slide to a specific slot number (e.g., making it slide 1 or the last slide) without changing its ID.\nDon\'t use when: Shifting a slide just one step up or down — use deck.move_slide instead.\nArguments: id (required deck UUID), revision (required latest positive integer revision), slideId (required slide UUID from deck.get), position (required 1-based integer within the current slide count).\nReturns: Updated deck outline with reordered slides and incremented revision (full SlideDeck for user callers).\nSide effects: Moves the slide in storage and records an undo snapshot. Does not change slide IDs or content.\nFails when: Throws CommandRefusal with code INPUT if deck or slideId is unavailable or position exceeds the deck’s slide count; Error on stale revision; BUSY while undoing; or UNAVAILABLE if disabled.\nKeywords: move slide to position, jump slide order, place slide first. Examples: "Move the conclusion slide to position 2"; "Put this slide at the very beginning of the deck".',
    input: deckMoveTo, output: editReply, risk: 'local-reversible',
    apply: (data, caller) => editResult(store.edit({ type: 'move_to', ...data }), caller) }));
  registry.register(command({ id: 'deck.set_style', description: 'Patch the shared style of an HTML slide deck, including colors, fonts, spacing, header, and footer HTML.\nUse when: Updating global design tokens or shared header/footer chrome across a designed HTML presentation.\nDon\'t use when: Applying a preset theme to a structured non-HTML deck — use deck.apply_theme instead; editing one slide’s HTML or content — use deck.update_slide instead.\nArguments: id (required deck UUID), revision (required latest positive integer revision), style (required deckStylePatch object; read current values first via deck.get).\nReturns: Updated deck outline with incremented revision (full SlideDeck for user callers).\nSide effects: Merges and saves the sanitized shared style and records an undo snapshot. Does not modify individual slide bodies.\nFails when: Throws CommandRefusal with code INPUT if deck is unavailable, style fields are invalid; Error on stale revision; BUSY while undoing; or UNAVAILABLE if disabled.\nKeywords: edit deck style, presentation colors fonts, slide header footer. Examples: "Change the deck’s accent color to navy"; "Update the shared footer across my presentation".',
    input: deckSetStyle, output: editReply, risk: 'local-reversible', guidanceCapabilities: ['slide-design'],
    apply: (data, caller) => editResult(store.edit({ type: 'set_style', ...data },
      (next, previous) => authorizeReferences(assets, caller, next, previous)), caller) }));
}

const copyTitle = (title: string) => deckTitle.parse(`${title.slice(0, 115).trimEnd()} copy`);

function describe(what: string, use: string, dont: string, args: string, returns: string, side: string, fails: string, keywords: string, examples: string) {
  return [what, `Use when: ${use}`, `Don't use when: ${dont}`, `Arguments: ${args}`, `Returns: ${returns}`, `Side effects: ${side}`,
    `Fails when: ${fails}`, `Keywords: ${keywords}. Examples: ${examples}.`].join('\n');
}

function registerDeckText({ registry, store, assets }: Ports & { registry: SlideToolRegistry }) {
  registry.register(command({ id: 'deck.duplicate', description: describe('Copy a whole slide deck into a new deck.',
    'The user asks for a copy of a presentation.', 'Copying one slide, use deck.duplicate_slide.',
    'id (deck UUID), revision (latest) and an optional title; defaults to the old title plus "copy".',
    'The new deck outline (full SlideDeck for user callers).', 'Saves a new deck; the original is unchanged.',
    'the deck is unavailable or the revision is stale.', 'duplicate deck, copy presentation', '"Make a copy of my pitch deck"'),
    input: deckCopy, output: z.union([fullDeck, outlineSchema]), risk: 'local-reversible', apply: (input, caller) => {
      const source = savedDeck(store, input, caller);
      const copy = store.create({ title: input.title ?? copyTitle(source.title), theme: source.theme,
        ...(source.style && { style: source.style }), slides: source.slides.map(slide => slide.content) },
      draft => authorizeReferences(assets, caller, draft));
      return editResult(copy, caller);
    } }));
  registry.register(command({ id: 'deck.find', description: describe('Find text across every slide of a deck.',
    'Locating a word or phrase in titles, body text, speaker notes or HTML slides.', 'Changing the text, use deck.replace_text.',
    'id (deck UUID), find and optional matchCase.', 'revision, total and matches with slideId, slide number, field and text.',
    'None (read-only).', 'the deck is unavailable.', 'find in slides, search presentation', '"Which slides mention revenue?"'),
    input: deckFindText, output: z.strictObject({ revision: z.number().int(), total: z.number().int(), matches: z.array(z.strictObject({
      slideId: z.uuid(), slide: z.number().int(), field: z.string(), text: z.string() })) }),
    risk: 'read', apply: ({ id, ...query }, caller) => {
      const deck = savedDeck(store, { id }, caller);
      const matches = findText(deck, query);
      return { revision: deck.revision, total: matches.length, matches: matches.slice(0, 200) };
    } }));
  registry.register(command({ id: 'deck.replace_text', description: describe('Replace text on every slide of a deck.',
    'The user asks to find and replace a word or phrase throughout a presentation.', 'Editing one slide, use deck.update_slide.',
    'id (deck UUID), revision (latest), find, replace and optional matchCase. HTML tags and styles are never changed.',
    'Updated deck outline and replaced, the number of matches changed.', 'Saves the deck; deck.undo reverts all the replacements at once.',
    'nothing matches, a field would become too long, or the revision is stale.', 'find and replace in slides, rename term',
    '"Change Acme to Apex on every slide"'),
    input: deckReplaceText, output: z.union([fullDeck, outlineSchema.extend({ replaced: z.number().int() })]), risk: 'local-reversible',
    apply: (input, caller) => {
      const { replaced } = replaceText(savedDeck(store, input, caller), input);
      const deck = store.edit({ type: 'replace_text', ...input }, (next, previous) => authorizeReferences(assets, caller, next, previous));
      return caller.actor === 'user' ? deck : { ...outline(deck), replaced };
    } }));
}

function registerDeckDelete({ registry, store }: { registry: SlideToolRegistry; store: DeckStore }) {
  registry.register(command({
    id: 'deck.delete',
    description: 'Permanently delete a saved slide deck.\nUse when: The user explicitly requests deletion of an entire presentation.\nDon\'t use when: Removing one slide — use deck.remove_slide instead.\nArguments: id (required deck UUID) and revision (required latest positive integer from deck.get).\nReturns: Object { id, deleted: true }.\nSide effects: Removes the deck and its saved edit history from the current workspace after host approval.\nFails when: The host denies confirmation, the deck is unavailable, or the saved revision changed.\nKeywords: delete deck, remove presentation. Examples: "Delete the old pitch deck"; "Permanently remove this presentation".',
    input: deckUndo,
    output: z.strictObject({ id: z.uuid(), deleted: z.literal(true) }),
    risk: 'destructive',
    approval: { title: 'Delete slide deck', actionVerb: 'Delete', approval: { class: 'delete', confirmation: 'plan' } },
    summarizeApproval: ({ input }) => {
      const { id, revision } = deckUndo.parse(input);
      const deck = store.get({ id });
      const facts = [{ label: 'Deck ID', value: id }, { label: 'Revision', value: String(revision) }];
      // A renamed deck's current title does not describe the revision the caller selected.
      if (deck.revision !== revision) return { summary: 'The selected deck revision has changed.', facts };
      const title = deck.title.replace(/\s+/gu, ' ').trim();
      return { summary: `Permanently delete “${title}” and its edit history.`,
        facts: [{ label: 'Deck title', value: title }, ...facts] };
    },
    apply: ({ id, revision }) => {
      store.deleteDeck({ deckId: id, workspaceId: store.workspaceId, expectedRevision: revision });
      return { id, deleted: true };
    },
  }));
}

function registerDeckImport({ registry, store, deckImport, ...ports }: Ports & { registry: SlideToolRegistry }) {
  if (!deckImport) return;
  const count = z.number().int().nonnegative();
  registry.register(command({
    id: 'deck.import',
    description: 'Import a presentation file as a new editable slide deck.\nUse when: The user asks to import a shared presentation or template.\nDon\'t use when: Creating a deck from scratch, which uses deck.create, or editing an existing deck.\nArguments: source (required reference granted by the host).\nReturns: The saved deck ID, title, optional slug, chat preview surfaceId when available, and omission counts. hiddenSlides counts source slides that were hidden and are now shown. tables counts tables converted to plain paragraphs.\nSide effects: Saves a new deck and supported pictures and emits a chat preview when available.\nFails when: The file is inaccessible, invalid, or exceeds the host import limits.\nKeywords: import slides, presentation template, editable deck. Examples: "Import this presentation as slides"; "Create a deck from the shared template".',
    input: z.strictObject({ source: z.string().trim().min(1).max(512) }),
    output: z.strictObject({ id: z.uuid(), slug: z.string().optional(), title: z.string(), ...previewFields,
      omitted: z.strictObject({ charts: count, drawings: count, pictures: count, hiddenSlides: count.optional(), tables: count.optional() }) }),
    risk: 'local-reversible',
    apply: async ({ source }, caller) => {
      const file = await deckImport.open(source, caller);
      const deck = await importPresentation({ ...file, store, port: deckImport, context: caller, signal: caller.signal });
      return { ...deck, ...await deckPreview(deck, caller, 'deck.import', ports) };
    },
  }));
}

function registerDeckHistory({ registry, store, assets }: Ports & { registry: SlideToolRegistry }) {
  registry.register(command({
    id: 'deck.history', description: describe('Read earlier snapshots of a saved deck for the editor.',
      'The editor opens version history.', 'Reading the current deck, use deck.get.',
      'id and the current saved revision.', 'Earlier deck outlines with titles, layouts and speaker notes, newest first.', 'None (read-only).',
      'the deck or revision is unavailable.', 'slide deck version history', '"Show earlier versions"'),
    input: deckUndo, ...nativeOutput, risk: 'read', apply: (target) => store.history(target),
  }));
  registry.register(command({
    id: 'deck.restore', description: describe('Restore an earlier snapshot of a saved deck.',
      'The editor user chooses a version in history.', 'Undoing the latest edit, use deck.undo.',
      'id, current saved revision, and zero-based version index from deck.history.', 'The restored deck at its new revision.',
      'Saves the earlier draft and records the current draft for undo.', 'the revision or version is unavailable.',
      'restore slide deck version', '"Restore this version"'),
    input: deckRestore, ...nativeOutput, risk: 'local-reversible',
    apply: (input, caller) => store.edit({ type: 'restore', ...input }, (next, previous) => authorizeReferences(assets, caller, next, previous)),
  }));
}

export function registerDeckCommands(ports: Ports & { registry: SlideToolRegistry }) {
  registerDeckReads(ports);
  registerDeckImport(ports);
  registerDeckNavigation(ports);
  registerDeckExport(ports);
  registerDeckWrites(ports);
  if (ports.deckDelete !== false) registerDeckDelete(ports);
  registerDesignedDeckWrites(ports);
  registerDeckText(ports);
  registerDeckHistory(ports);
}

import { registerSlideReview } from './review.js';
export { registerSlideReview };
export type { SlideToolRegistry, SlideTool, CommandCaller } from './tool-contract.js';

/** Bind the frozen Slides definitions to Jini's existing executor and the host's session policy. */
export function registerSlidesTools({
  registry, policy, caller, ...ports
}: Ports & {
  registry: import('@jini-ai/core').ToolRegistry;
  policy: import('@jini-ai/core').ToolPolicy;
  caller: (context: import('@jini-ai/core').ToolExecutionContext) => CommandCaller;
  markups: import('./slide-markups.js').SlideMarkups;
}) {
  const slides: SlideToolRegistry = {
    register: (tool) => {
      registry.register({
        policy,
        descriptor: defineTool({
          id: tool.id,
          purpose: tool.description.split('\n')[0]!.slice(0, 160),
          description: tool.description,
          inputSchema: tool.inputSchema ?? z.toJSONSchema(tool.input, { io: 'input' }),
          readOnly: tool.risk === 'read',
          // The executor must wait for the host before running a destructive command.
          ...(tool.risk === 'destructive' && { requiresConfirmation: true, sideEffects: 'mutates-durable-state' as const }),
          ...(tool.approval && { metadata: tool.approval }),
          // Keep the native bridge callable while letting hosts filter it out of model discovery.
          ...(tool.uiOnly && { metadata: { ...tool.approval, callerScope: 'authenticated-frontend' as const } }),
          ...(tool.outputSchema && { outputSchema: tool.outputSchema }),
        }),
        ...(tool.summarizeApproval && { summarizeApproval: tool.summarizeApproval }),
        // The open tool discovers the canonical id field but still accepts the legacy deckId field.
        invocationSchema: z.toJSONSchema(tool.input, { io: 'input' }),
        handler: async (context, options) => {
          const parsed = tool.input.safeParse(context.input);
          if (!parsed.success) throw new OfficeError('invalid-data', parsed.error.issues.map(({ message }) => message).join('. '));
          const scope = caller(context);
          // Marking a tool for the screen only lets hosts hide it; a call by name must be refused too.
          if (tool.uiOnly && scope.actor !== 'user') {
            throw new OfficeError('missing-capability', 'This action runs only from the Slides page.');
          }
          return tool.apply(parsed.data, {
            ...scope,
            signal: context.signal,
            ...(options && { tool: { options } }),
          });
        },
      });
    },
  };
  registerDeckCommands({ ...ports, registry: slides });
  registerSlideReview({ ...ports, registry: slides });
}
