import { OfficeError } from '../core/errors.js';
import type { DeckDraft, DeckStyle, SlideContent } from './schema.js';
import type { SlideAssets, SlideReferenceKind } from './slide-ports.js';
import { libraryRefs } from './slide-html.js';
import type { CommandCaller } from './tool-contract.js';

type Reference = { reference: string; kind: SlideReferenceKind };

const images = (html: string): Reference[] => [...libraryRefs(html)].map((reference) => ({ reference, kind: 'image' }));

function slideReferences(content: SlideContent | undefined): Reference[] {
  if (content?.layout === 'html') return images(content.html);
  if (content?.layout === 'image' && content.image) return [{ reference: content.image.reference, kind: 'image' }];
  if (content?.layout === 'chart' && content.source) return [{ reference: content.source.reference, kind: 'chart' }];
  return [];
}

const styleReferences = (style: DeckStyle | undefined) => style ? images(`${style.header} ${style.footer}`) : [];

const key = ({ kind, reference }: Reference) => `${kind} ${reference.toLowerCase()}`;

function added(next: Reference[], previous: Reference[]) {
  const known = new Set(previous.map(key));
  return next.filter((item) => !known.has(key(item)));
}

/** What the slide already held. A layout change places every reference anew, so none carries over. */
function held(content: SlideContent, previous: SlideContent | undefined) {
  return previous?.layout === content.layout ? slideReferences(previous) : [];
}

function check(assets: SlideAssets, { reference, kind }: Reference, caller: CommandCaller) {
  const result: unknown = assets.authorize?.(reference, kind, caller);
  if (typeof (result as PromiseLike<unknown> | undefined)?.then !== 'function') return;
  // The deck is saved as soon as this returns, so a later refusal would be too late.
  void Promise.resolve(result).catch(() => undefined);
  throw new OfficeError('missing-capability', 'The slide reference check must be synchronous.');
}

/** Ask the host about every Library reference this change puts somewhere it was not. The person's own edits are not checked. */
export function authorizeReferences(assets: SlideAssets, caller: CommandCaller, next: DeckDraft, previous?: DeckDraft) {
  if (caller.actor === 'user') return;
  const before = new Map(previous?.slides.map((slide) => [slide.id, slide.content]));
  const references = [
    ...next.slides.flatMap((slide) => added(slideReferences(slide.content), held(slide.content, before.get(slide.id)))),
    ...added(styleReferences(next.style), styleReferences(previous?.style)),
  ];
  for (const item of references) check(assets, item, caller);
}
