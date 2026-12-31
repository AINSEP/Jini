import { z } from 'zod';
import { defaultStyleGuide, styleGuide, stylePatch } from './document-style.js';


export const deckTheme = z.enum(['paper', 'midnight', 'fern', 'terracotta']);
export const slideLayout = z.enum(['title', 'bullets', 'image', 'two-column', 'chart', 'html']);
export const libraryAsset = z.templateLiteral(['LIB:', z.uuid()]);
export const deckTitle = z.string().trim().min(1).max(120);
const title = z.string().max(120);
const notes = z.string().max(6000);
const subtitle = z.string().max(280);
const bullets = z.array(z.string().max(160)).max(8);
const image = z.strictObject({ reference: libraryAsset, alt: z.string().max(200) });
const column = z.strictObject({ heading: z.string().max(64), text: z.string().max(720) });
export const chartSource = z.strictObject({
  reference: libraryAsset, worksheet: z.string().max(31),
  range: z.string().trim().toUpperCase().regex(/^[A-Z]{1,3}[1-9]\d{0,4}:[A-Z]{1,3}[1-9]\d{0,4}$/u, 'Enter a range such as A1:B8.'),
  headers: z.boolean(),
});
export const chartType = z.enum(['bar', 'line', 'pie']).describe('Chart slide style: vertical bar, line or pie.');
const common = { title, notes };
export const slideSize = { width: 960, height: 540 } as const;
export const maxSlideHtml = 100_000;
export const maxChromeHtml = 20_000;
const htmlFields = {
  html: z.string().max(maxSlideHtml).describe('Static HTML fragment. Supports CSS, Tailwind, inline SVG and approved LIB: image references.'),
  section: z.string().max(120), footnote: z.string().max(360), chrome: z.boolean(),
};
export const htmlSlide = z.strictObject({
  ...common, layout: z.literal('html'), html: htmlFields.html,
  notes: notes.default(''), section: htmlFields.section.default(''), footnote: htmlFields.footnote.default(''), chrome: htmlFields.chrome.default(true),
});
export const deckStyle = styleGuide.extend({ header: z.string().max(maxChromeHtml), footer: z.string().max(maxChromeHtml) });
export const deckStylePatch = stylePatch.extend({ header: deckStyle.shape.header.optional(), footer: deckStyle.shape.footer.optional() });
export type DeckStyle = z.infer<typeof deckStyle>;
export const defaultDeckStyle: DeckStyle = { ...defaultStyleGuide, header: '', footer: '' };
export const slideContent = z.discriminatedUnion('layout', [
  z.strictObject({ ...common, layout: z.literal('title'), subtitle }),
  z.strictObject({ ...common, layout: z.literal('bullets'), bullets }),
  z.strictObject({ ...common, layout: z.literal('image'), image: image.nullable() }),
  z.strictObject({ ...common, layout: z.literal('two-column'), left: column, right: column }),
  z.strictObject({ ...common, layout: z.literal('chart'), source: chartSource.nullable(), chartType: chartType.optional() }),
  htmlSlide,
]);
export const slidePatch = z.strictObject({
  layout: slideLayout, title, notes, subtitle, bullets, image: image.nullable(), left: column, right: column,
  source: chartSource.nullable(), chartType, ...htmlFields,
}).partial();

export type SlideContent = z.infer<typeof slideContent>;
export type SlidePatch = z.infer<typeof slidePatch>;
export type SlideLayout = z.infer<typeof slideLayout>;
export type DeckTheme = z.infer<typeof deckTheme>;
export type ChartSource = z.infer<typeof chartSource>;
export type ChartType = z.infer<typeof chartType>;
export type ChartData = { series: string; points: { label: string; value: number }[] };

export function blankSlide(layout: SlideLayout, title = '', notes = ''): SlideContent {
  switch (layout) {
    case 'title': return { layout, title, notes, subtitle: '' };
    case 'bullets': return { layout, title, notes, bullets: [] };
    case 'image': return { layout, title, notes, image: null };
    case 'two-column': return { layout, title, notes, left: { heading: '', text: '' }, right: { heading: '', text: '' } };
    case 'chart': return { layout, title, notes, source: null };
    case 'html': return { layout, title, notes, html: '', section: '', footnote: '', chrome: true };
  }
}

export type DeckSlide = { id: string; content: SlideContent };
export type DeckDraft = { title: string; theme: DeckTheme; slides: DeckSlide[]; style?: DeckStyle };
export type DeckVersion = { title: string; slides: { id: string; title: string; layout: SlideLayout; notes: string }[] };
export type DeckTarget = { id: string; revision: number };
export type SlideDeck = DeckDraft & DeckTarget & { slug?: string; canUndo: boolean };
export type DeckSummary = DeckTarget & { slug?: string; title: string; slideCount: number; theme: DeckTheme };

const id = z.uuid();
const target = { id, revision: z.number().int().positive() };
const slideId = { slideId: id };
export const deckCreate = z.strictObject({
  title: deckTitle, theme: deckTheme.optional(), style: deckStylePatch.optional(),
  slides: z.array(slideContent).min(1).optional(),
});
export const deckAddSlide = z.strictObject({ ...target, slide: slideContent, afterSlideId: id.optional(),
  position: z.number().int().min(1).optional() });
export const deckUpdateSlide = z.strictObject({ ...target, ...slideId, patch: slidePatch });
export const deckApplyTheme = z.strictObject({ ...target, theme: deckTheme });
export const deckAddress = z.string().min(1).max(180).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/iu);
export const deckGet = z.strictObject({ id: deckAddress.describe('Deck slug or UUID') });
export const deckUndo = z.strictObject(target);
export const deckRestore = deckUndo.extend({ version: z.number().int().nonnegative() });
const deckExportFormat = z.enum(['pptx', 'pdf', 'png']);
export type DeckExportFormat = z.infer<typeof deckExportFormat>;
export const deckSaved = deckGet.extend({ revision: target.revision }).partial();
export const deckExport = deckSaved.extend({ format: deckExportFormat, slideId: id.optional() });
export const deckPresent = deckSaved.extend({ slideId: id.optional(), mode: z.enum(['presenter', 'audience']).optional() });
export const deckExportMime: Record<DeckExportFormat, string> = {
  pdf: 'application/pdf', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', png: 'image/png',
};
export function deckExportName(title: string, format: DeckExportFormat, position?: number) {
  const name = title.replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '_').trim() || 'Slides';
  return `${name}${format === 'png' && position !== undefined ? ` - Slide ${position}` : ''}.${format}`;
}
export const deckRename = z.strictObject({ ...target, title: deckTitle });
export const deckMoveSlide = z.strictObject({ ...target, ...slideId, direction: z.enum(['up', 'down']) });
export const deckRemoveSlide = z.strictObject({ ...target, ...slideId });
export const deckDuplicateSlide = z.strictObject({ ...target, ...slideId });
export const deckCopy = z.strictObject({ ...target, title: deckTitle.optional() });
export const deckFindText = z.strictObject({ id, find: z.string().min(1).max(500), matchCase: z.boolean().optional() });
export const deckReplaceText = z.strictObject({ ...target, find: z.string().min(1).max(500), replace: z.string().max(6000),
  matchCase: z.boolean().optional() });
export const deckMoveTo = z.strictObject({ ...target, ...slideId, position: z.number().int().min(1) });
export const deckSetStyle = z.strictObject({ ...target, style: deckStylePatch });
export const deckPreview = z.strictObject({ ...target, ...slideId, draft: slideContent.optional(), editable: z.boolean().optional(), boxes: z.boolean().optional() });
export const deckCapture = z.strictObject({ ...target, ...slideId, markup: z.boolean().optional() });
export const deckMarkupSave = z.strictObject({ ...target, ...slideId,
  dataUrl: z.string().max(8_000_000).regex(/^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/u), note: z.string().max(4000) });
export const deckRequest = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('list') }),
  deckGet.extend({ type: z.literal('get') }),
  deckGet.extend({ type: z.literal('open') }),
  deckCreate.extend({ type: z.literal('create') }),
  deckAddSlide.extend({ type: z.literal('add_slide') }),
  deckUpdateSlide.extend({ type: z.literal('update_slide') }),
  deckApplyTheme.extend({ type: z.literal('apply_theme') }),
  deckRename.extend({ type: z.literal('rename') }),
  deckMoveSlide.extend({ type: z.literal('move_slide') }),
  deckRemoveSlide.extend({ type: z.literal('remove_slide') }),
  deckDuplicateSlide.extend({ type: z.literal('duplicate_slide') }),
  deckMoveTo.extend({ type: z.literal('move_to') }),
  deckReplaceText.extend({ type: z.literal('replace_text') }),
  deckSetStyle.extend({ type: z.literal('set_style') }),
  deckPreview.extend({ type: z.literal('preview') }),
  deckUndo.extend({ type: z.literal('undo') }),
  deckUndo.extend({ type: z.literal('history') }),
  deckRestore.extend({ type: z.literal('restore') }),
  deckExport.required({ id: true, revision: true }).extend({ type: z.literal('export') }),
  z.strictObject({ type: z.literal('chart'), source: chartSource }),
  z.strictObject({ type: z.literal('image'), reference: libraryAsset }),
]);

export type DeckRequest = z.infer<typeof deckRequest>;
export type DeckEditRequest = Extract<DeckRequest, { type: 'add_slide' | 'update_slide' | 'apply_theme' | 'rename' |
  'move_slide' | 'move_to' | 'remove_slide' | 'duplicate_slide' | 'replace_text' | 'set_style' | 'undo' | 'restore' }>;
export type DeckDownload = { name: string; bytes: Uint8Array };
export type SlideScreenshot = { dataUrl: string; width: number; height: number };
type DeckReplies = {
  list: DeckSummary[]; history: DeckVersion[]; chart: ChartData; image: Uint8Array; preview: string; export: SlideDeck | DeckDownload;
};
type DeckReply<C extends DeckRequest> = C extends { type: infer T }
  ? T extends keyof DeckReplies ? DeckReplies[T] : SlideDeck : never;

export const isHtmlDeck = (deck: Pick<DeckDraft, 'slides' | 'style'>) =>
  deck.style !== undefined || deck.slides.some(({ content }) => content.layout === 'html');

export interface DecksBridge {
  request: <C extends DeckRequest>(input: C) => Promise<DeckReply<C>>;
  onChanged: (input: { listener: () => void }) => () => void;
}
