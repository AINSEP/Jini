import { z } from 'zod';
import { deckAddress } from './schema.js';
const slidesPanelId = 'slides';
export const slidesHash = (id?: string) => id ? `#/slides/${id}` : '#/slides';
export function deckIdFromHash(hash: string) {
  const [route, deck] = hash.replace(/^#\/?/u, '').split(/[/?]/u);
  return route === slidesPanelId ? deckAddress.safeParse(deck).data : undefined;
}

export function presentationFromHash(hash: string) {
  const [, , action, mode, slide] = hash.replace(/^#\/?/u, '').split(/[/?]/u);
  const slideId = z.uuid().safeParse(slide).data;
  if (action === 'present' && (mode === 'presenter' || mode === 'audience') && slideId) return { mode, slideId } as const;
}
