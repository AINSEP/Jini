import { z } from 'zod/v3';
import { resolveSlideIds, type SlideIds } from '../compatibility.js';

const propsSchema = z.object({ deckId: z.string().uuid(), title: z.string() });
export function createChatDeckSpec(ids?: SlideIds) {
  return { id: resolveSlideIds(ids).component, provider: 'desktop', capabilities: ['slide decks'], propsSchema };
}

export const chatDeckSpec = createChatDeckSpec();
