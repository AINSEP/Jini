import { OfficeError } from '../core/errors.js';
import { slideContent, type DeckDraft, type SlideContent } from './schema.js';

/** Find and replace over the text a person can edit on a slide: titles, body, notes and, in HTML slides, visible text. */

export type TextQuery = { find: string; matchCase?: boolean | undefined };
export type TextMatch = { slideId: string; slide: number; field: string; text: string };

const escapeHtml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const pattern = ({ find, matchCase }: TextQuery) => new RegExp(find.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), matchCase ? 'gu' : 'giu');

/** Splits HTML so that odd entries are markup, comments, styles or scripts, which are never searched. */
const htmlParts = (html: string) => html.split(/(<style\b[\s\S]*?<\/style>|<script\b[\s\S]*?<\/script>|<!--[\s\S]*?-->|<[^>]*>)/giu);

type Visit = (field: string, text: string, html: boolean) => string;

/** Calls `visit` on every text field and writes back what it returns. */
function mapText(content: SlideContent, visit: Visit): SlideContent {
  const plain = (field: string, text: string) => visit(field, text, false);
  const common = { title: plain('title', content.title), notes: plain('notes', content.notes) };
  switch (content.layout) {
    case 'title': return { ...content, ...common, subtitle: plain('subtitle', content.subtitle) };
    case 'bullets': return { ...content, ...common, bullets: content.bullets.map((bullet, index) => plain(`bullet ${index + 1}`, bullet)) };
    case 'image': return { ...content, ...common, image: content.image && { ...content.image, alt: plain('image description', content.image.alt) } };
    case 'two-column': {
      const column = (side: string, { heading, text }: { heading: string; text: string }) =>
        ({ heading: plain(`${side} heading`, heading), text: plain(`${side} text`, text) });
      return { ...content, ...common, left: column('left', content.left), right: column('right', content.right) };
    }
    case 'chart': return { ...content, ...common };
    case 'html': return { ...content, ...common, html: visit('html', content.html, true),
      section: plain('section', content.section), footnote: plain('source line', content.footnote) };
  }
}

/** The pieces of one field that can be searched: the whole text, or the text between HTML tags. */
function searchable(text: string, html: boolean) {
  return html ? htmlParts(text).filter((_part, index) => index % 2 === 0) : [text];
}

export function findText(draft: DeckDraft, query: TextQuery): TextMatch[] {
  const matches: TextMatch[] = [];
  draft.slides.forEach(({ id, content }, index) => {
    mapText(content, (field, text, html) => {
      const find = pattern({ ...query, find: html ? escapeHtml(query.find) : query.find });
      for (const part of searchable(text, html)) {
        if (part.search(find) >= 0) matches.push({ slideId: id, slide: index + 1, field, text: part.trim().slice(0, 200) });
      }
      return text;
    });
  });
  return matches;
}

function replaceIn(text: string, html: boolean, query: TextQuery & { replace: string }, count: () => void) {
  const find = pattern({ ...query, find: html ? escapeHtml(query.find) : query.find });
  const value = html ? escapeHtml(query.replace) : query.replace;
  const swap = (part: string) => part.replace(find, () => { count(); return value; });
  return html ? htmlParts(text).map((part, index) => index % 2 ? part : swap(part)).join('') : swap(text);
}

/** The deck with every match replaced, and how many there were. */
export function replaceText(draft: DeckDraft, query: TextQuery & { replace: string }) {
  let replaced = 0;
  const slides = draft.slides.map((slide, index) => {
    const before = replaced;
    const content = mapText(slide.content, (_field, text, html) => replaceIn(text, html, query, () => { replaced++; }));
    if (replaced === before) return slide;
    const checked = slideContent.safeParse(content);
    if (!checked.success) {
      throw new OfficeError('invalid-data', `The replacement makes a field on slide ${index + 1} too long. Use shorter text.`);
    }
    return { ...slide, content: checked.data };
  });
  return { slides, replaced };
}
